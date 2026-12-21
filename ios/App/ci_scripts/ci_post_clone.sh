#!/bin/sh
set -e

echo "=== DNA 360 Xcode Cloud post-clone setup ==="

# Ensure Homebrew binaries are on PATH
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v node >/dev/null 2>&1; then
  echo "Installing Node.js via Homebrew..."
  brew install node
fi

if ! command -v pod >/dev/null 2>&1; then
  echo "Installing CocoaPods via Homebrew..."
  brew install cocoapods
fi

REPO_ROOT="${CI_PRIMARY_REPOSITORY_PATH:-$(cd "$(dirname "$0")/../../.." && pwd)}"
echo "Repository root: $REPO_ROOT"

cd "$REPO_ROOT"
echo "Installing JS dependencies..."
npm install --ignore-scripts --no-audit --no-fund

echo "Syncing Capacitor iOS web assets & config..."
npx cap copy ios

echo "Installing iOS CocoaPods..."
cd "$REPO_ROOT/ios/App"
pod install --repo-update

echo "=== Xcode Cloud post-clone complete ==="
