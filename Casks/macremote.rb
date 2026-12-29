cask "macremote" do
  version "1.0.1"
  sha256 "3a6c4e0a210f6ee27a1f3a0cb118035efa2c05b864597425927a72b88823c41f"

  url "https://github.com/xt2201/mac-remote/releases/download/v#{version}/MacRemote-#{version}-arm64.dmg"
  name "MacRemote"
  desc "Self-hosted iPhone Safari PWA remote control for macOS over Tailscale"
  homepage "https://github.com/xt2201/mac-remote"

  depends_on macos: ">= :sonoma"
  depends_on arch: :arm64

  app "MacRemote.app"

  zap trash: [
    "~/Library/Application Support/MacRemote",
    "~/Library/Logs/MacRemote",
    "~/Library/Preferences/com.local.macremote.plist",
    "~/Library/LaunchAgents/com.local.macremote.plist",
  ]

  caveats <<~EOS
    MacRemote is free open-source software without a paid Apple Developer ID.
    Install with --no-quarantine to launch immediately:
      brew install --cask xt2201/mac-remote/macremote --no-quarantine

    If macOS Gatekeeper blocks the first launch, either run:
      xattr -dr com.apple.quarantine /Applications/MacRemote.app
    or open System Settings → Privacy & Security → Open Anyway.
  EOS
end
