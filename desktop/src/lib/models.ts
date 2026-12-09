/** The one model/permission list shared by the topbar and both composers. */
export interface ModelOption {
  id: string;
  label: string;
  hint: string;
}

export const MODELS: ModelOption[] = [
  { id: "deepseek-flash", label: "deepseek-flash", hint: "快速" },
  { id: "deepseek-reasoner", label: "deepseek-reasoner", hint: "推理" },
  { id: "longcat", label: "LongCat-2.5", hint: "长上下文" },
];

export interface PermissionOption {
  id: string;
  label: string;
  hint: string;
}

export const PERMISSIONS: PermissionOption[] = [
  { id: "chat", label: "Chat", hint: "只读" },
  { id: "agent", label: "Agent", hint: "可写工作区" },
  { id: "full", label: "Full Access", hint: "无限制" },
];

export const DEFAULT_MODEL_ID = MODELS[0].id;
export const DEFAULT_PERMISSION_ID = "agent";
