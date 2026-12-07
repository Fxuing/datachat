export type GuideCategoryId = "getting-started" | "files" | "advanced" | "workflows" | "admin";

export type GuideIconKey =
  | "compass"
  | "sparkles"
  | "table"
  | "spreadsheet"
  | "database"
  | "paperclip"
  | "dashboard"
  | "report"
  | "share"
  | "clock"
  | "brain"
  | "shield"
  | "rocket"
  | "settings"
  | "layers"
  | "users"
  | "lock"
  | "plug"
  | "activity"
  | "barChart"
  | "gitBranch"
  | "code"
  | "workbook"
  | "wand";

export interface GuideActionLink {
  label: string;
  to: string;
  state?: {
    chatMode?: "datasource" | "file";
  };
}

export interface GuideStep {
  title: string;
  path?: string;
  detail: string;
  highlights?: string[];
  to?: string;
  linkLabel?: string;
}

export interface GuideFieldSpec {
  name: string;
  description: string;
  note?: string;
}

export interface GuideCallout {
  tone: "tip" | "warning";
  title: string;
  body: string;
}

export interface GuideFaqItem {
  question: string;
  answer: string;
}

export interface GuidePromptExample {
  label: string;
  prompt: string;
  chatMode?: "datasource" | "file";
}

export interface GuideArticle {
  slug: string;
  categoryId: GuideCategoryId;
  adminOnly?: boolean;
  icon: GuideIconKey;
  title: string;
  summary: string;
  audience: string;
  prerequisites: string[];
  entryPath: string;
  keywords: string[];
  primaryAction?: GuideActionLink;
  secondaryActions?: GuideActionLink[];
  steps: GuideStep[];
  fields?: GuideFieldSpec[];
  callouts?: GuideCallout[];
  examples?: GuidePromptExample[];
  faqs: GuideFaqItem[];
}

export interface GuideCategory {
  id: GuideCategoryId;
  title: string;
  description: string;
  adminOnly?: boolean;
}
