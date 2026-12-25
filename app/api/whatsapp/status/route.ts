import { NextRequest, NextResponse } from 'next/server'
import { APPROVED_TEMPLATES } from '@/lib/whatsapp'
import { getServerSession } from '@/lib/server-auth'
import { hasCapability } from '@/config/permissions'

export const dynamic = 'force-dynamic'

type TemplateAuditStatus =
  | 'APPROVED'
  | 'PENDING'
  | 'REJECTED'
  | 'PAUSED'
  | 'DISABLED'
  | 'IN_APPEAL'
  | 'LANGUAGE_MISMATCH'
  | 'MISSING_IN_META'
  | 'UNKNOWN'

interface TemplateAuditEntry {
  id: string
  name: string
  metaTemplateName: string
  expectedLanguage: string
  expectedCategory: string
  expectedParams: number
  status: TemplateAuditStatus
  metaLanguage?: string
  metaCategory?: string
}

export async function GET(req: NextRequest) {
  try {
    // 1. Authenticate caller session fail-closed (§4.1)
    const { session } = await getServerSession(req)
    if (!session) {
      return NextResponse.json(
        { error: 'Unauthorized: Valid authentication session required.', code: 'AUTH_REQUIRED' },
        { status: 401 }
      )
    }

    // 2. Reject member accounts and enforce staff whatsapp.send capability
    const roleSlug = session.user.role?.slug?.toLowerCase() || ''
    const isMember = session.user.type === 'MEMBER' || roleSlug === 'member'
    if (isMember || !hasCapability(session.user.role?.slug || '', 'whatsapp.send')) {
      return NextResponse.json(
        { error: 'Forbidden: Insufficient permissions to inspect WhatsApp status.', code: 'FORBIDDEN' },
        { status: 403 }
      )
    }

    const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || ''
    const accessToken = process.env.WHATSAPP_ACCESS_TOKEN?.trim() || ''
    const wabaId = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim() || ''
    const webhookConfigured = Boolean(
      process.env.WHATSAPP_APP_SECRET?.trim() && process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim()
    )
    const configured = Boolean(phoneId && accessToken)

    const basePayload = {
      configured,
      phoneNumberIdConfigured: Boolean(phoneId),
      phoneNumberIdMasked: phoneId ? `••••${phoneId.slice(-4)}` : null,
      accessTokenConfigured: Boolean(accessToken),
      wabaIdConfigured: Boolean(wabaId),
      webhookConfigured,
      catalogCount: APPROVED_TEMPLATES.length,
    }

    const isLiveCheck = new URL(req.url).searchParams.get('live') === '1'
    if (!isLiveCheck || !configured) {
      return NextResponse.json(basePayload)
    }

    // 3. Live Meta Graph API phone verification
    const phoneRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneId)}?fields=display_phone_number,verified_name,quality_rating`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
        cache: 'no-store',
      }
    )
    const phoneData = await phoneRes.json().catch(() => ({}))

    if (!phoneRes.ok) {
      const errorCode = phoneData?.error?.code
      let errorMsg = phoneData?.error?.message || 'Meta Graph API rejected credentials.'
      if (errorCode === 190) {
        errorMsg =
          'Meta access token expired or invalid (Error 190). Generate a Permanent System User Token and update WHATSAPP_ACCESS_TOKEN.'
      }
      return NextResponse.json({
        ...basePayload,
        liveCheck: {
          ok: false,
          errorCode,
          error: errorMsg,
        },
      })
    }

    let templateAudit: TemplateAuditEntry[] | undefined
    let approvedCount = 0
    let issueCount = 0
    let templateCheckError: string | undefined

    // 4. Live Meta WABA template audit (all 11 catalog templates)
    if (wabaId) {
      const tplRes = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(wabaId)}/message_templates?limit=100&fields=name,status,language,category`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: 'no-store',
        }
      )
      const tplData = await tplRes.json().catch(() => ({}))

      if (!tplRes.ok) {
        templateCheckError =
          tplData?.error?.message || 'Unable to fetch message templates from Meta WABA.'
      } else {
        const metaTemplates: Array<{
          name: string
          status?: string
          language?: string
          category?: string
        }> = Array.isArray(tplData?.data) ? tplData.data : []

        templateAudit = APPROVED_TEMPLATES.map((tpl) => {
          const matchesByName = metaTemplates.filter((m) => m.name === tpl.metaTemplateName)
          if (matchesByName.length === 0) {
            issueCount += 1
            return {
              id: tpl.id,
              name: tpl.name,
              metaTemplateName: tpl.metaTemplateName,
              expectedLanguage: tpl.language,
              expectedCategory: tpl.metaCategory,
              expectedParams: tpl.parameters.length,
              status: 'MISSING_IN_META' as const,
            }
          }

          const exactMatch = matchesByName.find((m) => m.language === tpl.language)
          if (exactMatch) {
            const normalizedStatus = (exactMatch.status || 'UNKNOWN').toUpperCase() as TemplateAuditStatus
            if (normalizedStatus === 'APPROVED') {
              approvedCount += 1
            } else {
              issueCount += 1
            }
            return {
              id: tpl.id,
              name: tpl.name,
              metaTemplateName: tpl.metaTemplateName,
              expectedLanguage: tpl.language,
              expectedCategory: tpl.metaCategory,
              expectedParams: tpl.parameters.length,
              status: normalizedStatus,
              metaLanguage: exactMatch.language,
              metaCategory: exactMatch.category,
            }
          }

          const fallbackMatch = matchesByName[0]
          issueCount += 1
          return {
            id: tpl.id,
            name: tpl.name,
            metaTemplateName: tpl.metaTemplateName,
            expectedLanguage: tpl.language,
            expectedCategory: tpl.metaCategory,
            expectedParams: tpl.parameters.length,
            status: 'LANGUAGE_MISMATCH' as const,
            metaLanguage: fallbackMatch.language,
            metaCategory: fallbackMatch.category,
          }
        })
      }
    }

    return NextResponse.json({
      ...basePayload,
      liveCheck: {
        ok: true,
        displayPhoneNumber: phoneData?.display_phone_number || null,
        verifiedName: phoneData?.verified_name || null,
        qualityRating: phoneData?.quality_rating || null,
        ...(templateAudit
          ? {
              templateAudit,
              approvedCount,
              issueCount,
            }
          : {}),
        ...(templateCheckError ? { templateCheckError } : {}),
      },
    })
  } catch (err: any) {
    console.error('WhatsApp Status Check Error:', err)
    return NextResponse.json(
      { error: err?.message || 'Internal error checking WhatsApp status' },
      { status: 500 }
    )
  }
}
