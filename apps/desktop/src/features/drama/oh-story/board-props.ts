// Adapted from zenstory-ai/oh-story-dsh@30ed909 (MIT). See LICENSE.
import type { DramaEpisodeProduction, DramaProductionSection, DramaDocumentTarget } from "./drama-production";
import type { CanvasViewport } from "./canvas-viewport";
import type { ProductionJob, ProductionSequenceItem, CanvasPoint, ProductionQueueEntry, ProductionMediaVersion as DramaMediaVersion } from "./production-runtime";
export interface Props {
  readonly sessionId: string;
  readonly production: DramaEpisodeProduction;
  readonly documents?: Readonly<Record<string, string>> | undefined;
  readonly updatingPaths?: readonly string[] | undefined;
  readonly cutListError?: string | undefined;
  readonly queue: readonly ProductionQueueEntry[];
  readonly section: DramaProductionSection;
  readonly selectedId: string | undefined;
  readonly jobs: readonly ProductionJob[];
  readonly versions: readonly DramaMediaVersion[];
  readonly libraryVersions: readonly DramaMediaVersion[];
  readonly selections: Readonly<Record<string, string>>;
  readonly manualReferences: Readonly<Record<string, readonly string[]>>;
  readonly sequence: readonly ProductionSequenceItem[];
  readonly canvas: Readonly<Record<string, CanvasPoint>>;
  readonly viewport: CanvasViewport | undefined;
  readonly onSectionChange: (section: DramaProductionSection) => void;
  readonly onSelect: (id: string | undefined) => void;
  readonly onNavigate: (target: DramaDocumentTarget) => void;
  readonly onJobsChange: (jobs: ProductionJob[]) => void;
  readonly onSelectionsChange: (selections: Record<string, string>) => void;
  readonly onManualReferencesChange: (references: Record<string, string[]>) => void;
  readonly onOpenMedia: (path: string) => void;
  readonly onSequenceChange: (sequence: ProductionSequenceItem[]) => void;
  readonly onCanvasChange: (canvas: Record<string, CanvasPoint>) => void;
  readonly onViewportChange: (viewport: CanvasViewport) => void;
  readonly onContinueInChat?: ((targetId?: string, prompt?: string) => void) | undefined;
  readonly onRefresh: () => void;
}
