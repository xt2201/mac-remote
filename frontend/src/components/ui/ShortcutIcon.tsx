import {
  Camera,
  Code,
  Compass,
  Folder,
  Globe,
  Headphones,
  MessageSquare,
  Music,
  Play,
  Power,
  Search,
  Settings,
  Terminal,
  Volume2,
  VolumeX,
  Zap,
} from "lucide-react";

interface ShortcutIconProps {
  name?: string;
  size?: number;
}

export function ShortcutIcon({ name, size = 18 }: ShortcutIconProps) {
  const key = (name ?? "").toLowerCase();
  const props = { size, strokeWidth: 1.55, "aria-hidden": true as const };

  switch (key) {
    case "terminal":
      return <Terminal {...props} />;
    case "code":
    case "vscode":
      return <Code {...props} />;
    case "browser":
    case "safari":
    case "chrome":
    case "globe":
      return <Globe {...props} />;
    case "finder":
    case "folder":
      return <Folder {...props} />;
    case "music":
    case "spotify":
      return <Music {...props} />;
    case "play":
    case "play-pause":
    case "media":
      return <Play {...props} />;
    case "volume":
    case "sound":
      return <Volume2 {...props} />;
    case "mute":
      return <VolumeX {...props} />;
    case "camera":
    case "screenshot":
      return <Camera {...props} />;
    case "search":
    case "spotlight":
      return <Search {...props} />;
    case "settings":
      return <Settings {...props} />;
    case "chat":
    case "slack":
    case "message":
      return <MessageSquare {...props} />;
    case "headphones":
      return <Headphones {...props} />;
    case "power":
      return <Power {...props} />;
    case "compass":
      return <Compass {...props} />;
    default:
      return <Zap {...props} />;
  }
}
