import type { ComponentType } from "react";
import {
  IconAudio,
  IconCode,
  IconFileText,
  IconGlobe,
  IconImage,
  IconSheet,
  IconVideo,
  type IconProps,
} from "../icons";
import { classifyFileView, isCodeExtension } from "./file-viewer-helpers";

export function fileTabIcon(resource?: string): ComponentType<IconProps> {
  if (!resource) return IconFileText;
  const category = classifyFileView(resource);
  if (category === "csv" || category === "tsv" || category === "workbook") return IconSheet;
  if (category === "image" || category === "svg") return IconImage;
  if (category === "video") return IconVideo;
  if (category === "audio") return IconAudio;
  if (category === "html") return IconGlobe;
  if (category === "json" || isCodeExtension(resource)) return IconCode;
  return IconFileText;
}
