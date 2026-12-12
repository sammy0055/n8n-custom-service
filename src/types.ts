export interface DriveFile {
  id?: string | null;
  name?: "output_files" | "input_files" | string | null;
  mimeType?: string | null;
  parents?: string[] | null;
  webViewLink?: string | null;
  modifiedTime?: string | null;
  size?: string | null;
}

export interface Range {
  start: number;
  end: number;
}

export interface Box {
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
}

export interface Entry {
  page: number;
  range: Range;
  box: Box;
  confidence?: number | null;
}

export interface Leaf {
  value: unknown;
  ranges?: Range[] | null;
}

export type ExtractionMetadataNode =
  | Leaf
  | { [key: string]: ExtractionMetadataNode }
  | ExtractionMetadataNode[];

export interface GroundedBlock {
  block_id: string;
  parent_id?: string | null;
  type?: string;
  grounding: Entry;
  atomic_grounding?: Entry[] | null;
}

export type GroundingNode =
  | GroundedBlock[]
  | { [key: string]: GroundingNode }
  | GroundingNode[]
  | null;

export interface Location {
  page: number;
  box: Box;
  block_ids: string[];
}

export interface GroundingFieldResult {
  value: unknown;
  locations: Location[];
}

export type GroundingResults = Record<string, GroundingFieldResult>;

export interface PageLabel {
  label: string;
  box: Box;
}

export interface GroundingArtifact {
  name: string;
  mimeType: "image/png";
  data: Buffer;
}
