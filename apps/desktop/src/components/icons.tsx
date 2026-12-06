import type { CSSProperties, SVGProps } from "react";
import {
  Activity,
  ArchiveRestore,
  ArrowDown,
  ArrowUpDown,
  ArrowUpRight,
  AtSign,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  ClipboardPaste,
  Code2,
  Copy,
  Database,
  Dot,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileSpreadsheet,
  GitPullRequestArrow,
  GripVertical,
  Image,
  Info,
  KeyRound,
  Link,
  LogOut,
  MicOff,
  Minus,
  Moon,
  MoreHorizontal,
  Music,
  PawPrint,
  PencilLine,
  PhoneOff,
  Play,
  Power,
  RefreshCcw,
  RefreshCw,
  RotateCw,
  Slash,
  Smile,
  Square,
  Sun,
  TextSelect,
  Trash2,
  TriangleAlert,
  Undo2,
  UserRound,
  Video,
  Volume2,
  Webhook,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  StarArchive,
  StarArrowUp,
  StarBell,
  StarBookOpen,
  StarBot,
  StarBranch,
  StarBrowser,
  StarChat,
  StarClock,
  StarCloudDown,
  StarDiff,
  StarFileText,
  StarFolder,
  StarFolderOpen,
  StarGlobe,
  StarKeyboard,
  StarListChecks,
  StarMark,
  StarMic,
  StarMonitor,
  StarNewProject,
  StarNewSession,
  StarPalette,
  StarPanel,
  StarPanelMaximize,
  StarPanelOpen,
  StarPanelRestore,
  StarPin,
  StarPlug,
  StarPlus,
  StarSearch,
  StarServer,
  StarSettings,
  StarShield,
  StarSidebar,
  StarSliders,
  StarSparkles,
  StarStop,
  StarTarget,
  StarTerminal,
  StarWaveform,
  StarWindowClose,
  StarWindowMaximize,
  StarWindowMinimize,
  StarWindowRestore,
  StarWorkflow,
  StarZap,
  type StarIconProps,
} from "./star-icons";

export type IconProps = StarIconProps;

/**
 * Lucide sizes are fixed px attributes. Multiply them by `--font-scale` so
 * chrome glyphs stay in proportion with the Appearance type scale (D343).
 */
function scaledIconBox(size: IconProps["size"] = 16): string {
  if (typeof size === "number" && Number.isFinite(size)) {
    return `calc(${size}px * var(--font-scale))`;
  }
  if (typeof size === "string" && size.trim()) {
    const value = size.trim();
    return /[a-z%]+$/i.test(value)
      ? `calc(${value} * var(--font-scale))`
      : `calc(${value}px * var(--font-scale))`;
  }
  return "calc(16px * var(--font-scale))";
}

function withScaledIconStyle(
  size: IconProps["size"],
  style?: CSSProperties,
): CSSProperties {
  const box = scaledIconBox(size);
  return { width: box, height: box, ...style };
}

/* Harmonious 1.65 stroke pairs Lucide utility glyphs with StarAI bespoke icons. */
function icon(Lucide: LucideIcon) {
  return function Icon({ size = 16, style, ...props }: IconProps) {
    return (
      <Lucide
        size={size}
        strokeWidth={1.65}
        {...props}
        style={withScaledIconStyle(size, style)}
      />
    );
  };
}

/* Frameless Windows/Linux caption glyphs (pixel-crisp 12x12 grid). */
export const IconWindowMinimize = StarWindowMinimize;
export const IconWindowMaximize = StarWindowMaximize;
export const IconWindowRestore = StarWindowRestore;
export const IconWindowClose = StarWindowClose;

/* Bespoke StarAI shell, navigation, composer, and settings icons. */
export const IconPlus = StarPlus;
export const IconPower = icon(Power);
export const IconPlay = icon(Play);
export const IconBookOpen = StarBookOpen;
/** Paste-from-clipboard actions (MCP config import). */
export const IconClipboard = icon(ClipboardPaste);
export const IconArchive = StarArchive;
export const IconArchiveRestore = icon(ArchiveRestore);
export const IconActivity = icon(Activity);
export const IconArrowUpDown = icon(ArrowUpDown);
export const IconSearch = StarSearch;
export const IconRefresh = icon(RefreshCcw);
export const IconChat = StarChat;
/** Session creation affordance. Keep it distinct from generic add actions. */
export const IconNewSession = StarNewSession;
export const IconFolder = StarFolder;
export const IconFolderOpen = StarFolderOpen;
export const IconNewProject = StarNewProject;
export const IconGripVertical = icon(GripVertical);
export const IconFileText = StarFileText;
export const IconGlobe = StarGlobe;
export const IconBranch = StarBranch;
export const IconTerminal = StarTerminal;
export const IconPencil = icon(PencilLine);
export const IconWrench = icon(Wrench);
export const IconPullRequest = icon(GitPullRequestArrow);
export const IconClock = StarClock;
export const IconAt = icon(AtSign);
export const IconSettings = StarSettings;
export const IconHelp = icon(CircleHelp);
export const IconPanel = StarPanel;
export const IconPanelOpen = StarPanelOpen;
export const IconPanelMaximize = StarPanelMaximize;
export const IconPanelRestore = StarPanelRestore;
export const IconDiff = StarDiff;
export const IconSidebar = StarSidebar;
export const IconArrowUp = StarArrowUp;
export const IconArrowDown = icon(ArrowDown);
export const IconCopy = icon(Copy);
/* Chat context menus: hand a message's rendered text to the platform selection. */
export const IconTextSelect = icon(TextSelect);
export const IconCode = icon(Code2);
export const IconDatabase = icon(Database);
export const IconCheck = icon(Check);
export const IconBell = StarBell;
export const IconBot = StarBot;
export const IconZap = StarZap;
export const IconCheckCheck = icon(CheckCheck);
export const IconShield = StarShield;
export const IconChevronDown = icon(ChevronDown);
export const IconClose = icon(X);
export const IconMinus = icon(Minus);
export const IconSquare = icon(Square);
export const IconSliders = StarSliders;
export const IconConfig = icon(RefreshCcw);
export const IconChevronLeft = icon(ChevronLeft);
export const IconExternal = icon(ExternalLink);
export const IconArrowUpRight = icon(ArrowUpRight);
export const IconChevronRight = icon(ChevronRight);
export const IconChevronUp = icon(ChevronUp);
export const IconUndo2 = icon(Undo2);
export const IconCloudDown = StarCloudDown;
export const IconDownload = icon(Download);
export const IconImage = icon(Image);
export const IconCamera = icon(Camera);
/* Composer attachment chips: one glyph per file family. */
export const IconSheet = icon(FileSpreadsheet);
export const IconAudio = icon(Music);
export const IconVideo = icon(Video);
export const IconReview = icon(RefreshCw);
export const IconKeyboard = StarKeyboard;
export const IconMic = StarMic;
export const IconMicOff = icon(MicOff);
export const IconWaveform = StarWaveform;
export const IconPhoneOff = icon(PhoneOff);
export const IconVolume = icon(Volume2);
export const IconPlug = StarPlug;
export const IconSlash = icon(Slash);
export const IconUser = icon(UserRound);
/** A signed-in vendor account, as opposed to a pasted key. */
export const IconKey = icon(KeyRound);
export const IconLogOut = icon(LogOut);
export const IconSparkles = StarSparkles;
export const IconListChecks = StarListChecks;
/** Goal mode: an outcome to reach, as opposed to Plan's list of steps. */
export const IconTarget = StarTarget;
export const IconBrowser = StarBrowser;
export const IconHook = icon(Webhook);
export const IconWorkflow = StarWorkflow;
export const IconLink = icon(Link);
export const IconPalette = StarPalette;
export const IconPerson = icon(Smile);
export const IconInfo = icon(Info);
export const IconServer = StarServer;
export const IconSun = icon(Sun);
export const IconMoon = icon(Moon);
export const IconMonitor = StarMonitor;
export const IconPet = icon(PawPrint);
export const IconSnapshot = icon(RotateCw);
export const IconGear = StarSettings;
export const IconPin = StarPin;
export const IconMore = icon(MoreHorizontal);
export const IconX = icon(X);
export const IconTrash = icon(Trash2);
export const IconStar = StarMark;
/* Toast status glyphs (see ToastHost) */
export const IconCircleCheck = icon(CircleCheck);
export const IconCircleAlert = icon(CircleAlert);
export const IconTriangleAlert = icon(TriangleAlert);
/* Password field reveal toggle (see PasswordInput). */
export const IconEye = icon(Eye);
export const IconEyeOff = icon(EyeOff);

export const IconStop = StarStop;

/* Heavy round-capped stroke renders Lucide's Dot at the old filled-dot size. */
export function IconDot({ size = 16, style, ...props }: IconProps) {
  return (
    <Dot
      size={size}
      strokeWidth={6.5}
      {...props}
      style={withScaledIconStyle(size, style)}
    />
  );
}

/** VS Code brand mark (settings open-target pill) — logos stay custom, no Lucide equivalent. */
export function IconVSCode(props: SVGProps<SVGSVGElement> & { size?: number }) {
  const { size = 14, style, ...rest } = props;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
      {...rest}
      style={withScaledIconStyle(size, style)}
    >
      <path
        d="M17.5 2.6 21 4.2v15.6l-3.5 1.6-9.2-7.2L3 17V7l5.3-2.8 9.2 7.2V2.6Z"
        fill="#0078D4"
      />
      <path
        d="M17.5 2.6v11.4L8.3 7.2 17.5 2.6Z"
        fill="#0090F1"
        opacity="0.92"
      />
      <path
        d="M8.3 16.8 17.5 21.4V10.6L8.3 16.8Z"
        fill="#0065A9"
        opacity="0.95"
      />
    </svg>
  );
}
