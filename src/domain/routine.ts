import type { ExpertReview, RoutineSpec, StepSpec, TargetZone, ValidationRule } from "./types";

const contentReview: ExpertReview = {
  status: "in_review",
  reviewerRole: "待邀请的专业化妆师",
  note: "当前为功能开发原型；正式比赛演示前必须完成逐步签字审核。"
};

const manualRule: ValidationRule = {
  id: "manual-confirmation",
  kind: "manual",
  advisoryOnly: true,
  message: "您可以按自己的节奏确认完成或跳过。"
};

function bilateralRule(left: string, right: string, dwellMs: number): ValidationRule[] {
  return [
    {
      id: `${left}-dwell`,
      kind: "point_in_zone",
      advisoryOnly: true,
      dwellMs,
      targetZoneIds: [left],
      message: "已观察到左侧区域附近的操作。"
    },
    {
      id: `${right}-dwell`,
      kind: "point_in_zone",
      advisoryOnly: true,
      dwellMs,
      targetZoneIds: [right],
      message: "已观察到右侧区域附近的操作。"
    },
    {
      id: `${left}-${right}-observed`,
      kind: "bilateral_observed",
      advisoryOnly: true,
      targetZoneIds: [left, right],
      message: "两侧都已观察到操作，可以进入下一步。"
    },
    manualRule
  ];
}

const browZones: TargetZone[] = [
  {
    id: "brow-user-left",
    label: "左眉建议区域",
    side: "user_left",
    kind: "eyebrow",
    anchorIds: [336, 296, 334, 293, 300],
    interactionPoint: "thumb_index_midpoint"
  },
  {
    id: "brow-user-right",
    label: "右眉建议区域",
    side: "user_right",
    kind: "eyebrow",
    anchorIds: [70, 63, 105, 66, 107],
    interactionPoint: "thumb_index_midpoint"
  }
];

const cheekZones: TargetZone[] = [
  {
    id: "cheek-user-left",
    label: "左侧腮红建议区域",
    side: "user_left",
    kind: "cheek",
    anchorIds: [345, 346, 347],
    interactionPoint: "index_fingertip"
  },
  {
    id: "cheek-user-right",
    label: "右侧腮红建议区域",
    side: "user_right",
    kind: "cheek",
    anchorIds: [116, 117, 118],
    interactionPoint: "index_fingertip"
  }
];

const lipZone: TargetZone = {
  id: "lips-center",
  label: "唇部建议区域",
  side: "center",
  kind: "lips",
  anchorIds: [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95],
  interactionPoint: "thumb_index_midpoint"
};

const steps: StepSpec[] = [
  {
    id: "prepare",
    order: 1,
    phase: "preparation",
    title: "准备与安全",
    instruction: "请先洗净双手，并把常用产品放在顺手的位置。皮肤如有破损或不适，请暂停化妆。",
    caption: "清洁双手，确认皮肤舒适，再开始。",
    ttsText: "第一步，准备与安全。请先洗净双手，把产品放在顺手的位置。如果皮肤有破损或不适，请暂停化妆。",
    completionText: "准备好了",
    safetyNotes: ["不与他人共用眼唇产品。", "出现刺痛、红肿或明显不适时立即停止。"],
    estimatedSeconds: 45,
    requiresCamera: false,
    handTracking: "off",
    targetZones: [],
    validationRules: [manualRule],
    completion: { mode: "user_confirm", allowSkip: true, recommendedRuleIds: [manualRule.id] },
    expertReview: { ...contentReview }
  },
  {
    id: "base",
    order: 2,
    phase: "base",
    title: "轻薄底妆",
    instruction: "先取少量底妆，从面中向外轻轻拍开。觉得足够时就停，不需要追求完全遮盖。",
    caption: "少量、多次，从面中向外轻拍。",
    ttsText: "第二步，轻薄底妆。先取少量，从面中向外轻轻拍开。觉得足够时就停。",
    completionText: "底妆完成",
    safetyNotes: ["避开破损皮肤。", "本步骤不判断肤色或粉底色号。"],
    estimatedSeconds: 120,
    requiresCamera: false,
    handTracking: "off",
    targetZones: [],
    validationRules: [manualRule],
    completion: { mode: "user_confirm", allowSkip: true, recommendedRuleIds: [manualRule.id] },
    expertReview: { ...contentReview }
  },
  {
    id: "brow",
    order: 3,
    phase: "eyebrow",
    title: "自然眉",
    instruction: "从眉头向眉尾轻轻补色，不要一次画得太重。先做一侧，再做另一侧。",
    caption: "沿自身眉形少量补色；引导线只是建议。",
    ttsText: "第三步，自然眉。从眉头向眉尾轻轻补色。先做一侧，再做另一侧。",
    completionText: "眉妆完成",
    safetyNotes: ["工具靠近眼周时放慢动作。", "系统只观察手是否接近区域，不判断眉妆质量。"],
    estimatedSeconds: 150,
    requiresCamera: true,
    handTracking: "optional",
    targetZones: browZones,
    validationRules: bilateralRule("brow-user-left", "brow-user-right", 700),
    completion: {
      mode: "user_confirm",
      allowSkip: true,
      recommendedRuleIds: ["brow-user-left-brow-user-right-observed"]
    },
    expertReview: { ...contentReview }
  },
  {
    id: "blush",
    order: 4,
    phase: "blush",
    title: "膏状腮红",
    instruction: "取少量膏状腮红，在笑肌附近轻点，再向外拍开。颜色不够可以慢慢叠加。",
    caption: "两侧少量轻拍，颜色可以慢慢叠加。",
    ttsText: "第四步，膏状腮红。取少量，在笑肌附近轻点，再向外拍开。",
    completionText: "腮红完成",
    safetyNotes: ["使用清洁手指或个人专用工具。", "目标椭圆不是统一审美标准，可按个人喜好调整。"],
    estimatedSeconds: 120,
    requiresCamera: true,
    handTracking: "optional",
    targetZones: cheekZones,
    validationRules: bilateralRule("cheek-user-left", "cheek-user-right", 700),
    completion: {
      mode: "user_confirm",
      allowSkip: true,
      recommendedRuleIds: ["cheek-user-left-cheek-user-right-observed"]
    },
    expertReview: { ...contentReview }
  },
  {
    id: "lip",
    order: 5,
    phase: "lip",
    title: "唇妆",
    instruction: "先从下唇中间开始，再补两侧。抿唇后看看是否舒适，需要时用纸巾轻按。",
    caption: "从唇中向两侧上色，舒适最重要。",
    ttsText: "第五步，唇妆。先从下唇中间开始，再补两侧。觉得舒适就可以停止。",
    completionText: "唇妆完成",
    safetyNotes: ["不要与他人共用唇部产品。", "嘴唇有伤口或不适时跳过。"],
    estimatedSeconds: 90,
    requiresCamera: true,
    handTracking: "optional",
    targetZones: [lipZone],
    validationRules: [
      {
        id: "lips-center-dwell",
        kind: "point_in_zone",
        advisoryOnly: true,
        dwellMs: 900,
        targetZoneIds: [lipZone.id],
        message: "已观察到唇部区域附近的操作，可以手动确认完成。"
      },
      manualRule
    ],
    completion: { mode: "user_confirm", allowSkip: true, recommendedRuleIds: ["lips-center-dwell"] },
    expertReview: { ...contentReview }
  },
  {
    id: "review",
    order: 6,
    phase: "review",
    title: "最终复盘",
    instruction: "请看看整体是否自然、舒适。这里没有分数，你可以回到上一步慢慢调整。",
    caption: "没有评分；按自己的感受决定是否调整。",
    ttsText: "第六步，最终复盘。请看看整体是否自然、舒适。这里没有分数，您可以回到上一步调整。",
    completionText: "完成并关闭摄像头",
    safetyNotes: ["如有任何刺激或不适，请卸除相关产品。"],
    estimatedSeconds: 60,
    requiresCamera: false,
    handTracking: "off",
    targetZones: [],
    validationRules: [manualRule],
    completion: { mode: "user_confirm", allowSkip: true, recommendedRuleIds: [manualRule.id] },
    expertReview: { ...contentReview }
  }
];

export const naturalGlowRoutine: RoutineSpec = {
  schemaVersion: "1.0",
  id: "silver-natural-glow",
  version: "0.1.0-prototype",
  locale: "zh-CN",
  title: "银龄自然气色妆",
  description: "一套节奏缓慢、可随时跳过、以舒适和自主为先的六步自然妆教程。",
  intendedAudience: ["银龄化妆新手", "轻中度低视力用户", "手部操作不便用户"],
  estimatedMinutes: [8, 12],
  requiredItems: ["个人常用底妆", "眉笔或眉粉", "膏状腮红", "个人唇部产品", "纸巾"],
  globalSafetyNotes: [
    "本工具不提供医学诊断、肤色判断或妆效评分。",
    "只使用个人产品或一次性工具，不共用眼唇用品。",
    "出现刺激、刺痛、红肿或其他不适时立即停止。"
  ],
  expertReview: { ...contentReview },
  steps
};

export function validateRoutine(routine: RoutineSpec): string[] {
  const errors: string[] = [];
  if (routine.schemaVersion !== "1.0") errors.push("不支持的教程数据版本。");
  if (!routine.id.trim() || !routine.version.trim()) errors.push("教程必须包含 ID 和版本号。");
  if (!routine.expertReview.reviewerRole.trim()) errors.push("教程缺少专家审核角色。");
  if (routine.steps.length !== 6) errors.push("教程必须包含六个步骤。");
  const ids = new Set<string>();
  for (const [index, step] of routine.steps.entries()) {
    if (step.order !== index + 1) errors.push(`步骤 ${step.id} 的 order 不连续。`);
    if (ids.has(step.id)) errors.push(`步骤 ID 重复：${step.id}`);
    ids.add(step.id);
    if (!step.title.trim() || !step.instruction.trim() || !step.caption.trim() || !step.ttsText.trim()) {
      errors.push(`步骤 ${step.id} 缺少指导文字、字幕或朗读文本。`);
    }
    if (!step.completion.allowSkip) errors.push(`步骤 ${step.id} 必须允许人工跳过。`);
    if (!step.safetyNotes.length) errors.push(`步骤 ${step.id} 缺少安全提示。`);
    if (!step.expertReview.reviewerRole.trim()) errors.push(`步骤 ${step.id} 缺少专家审核角色。`);

    const ruleIds = new Set(step.validationRules.map((rule) => rule.id));
    if (ruleIds.size !== step.validationRules.length) errors.push(`步骤 ${step.id} 的完成规则 ID 重复。`);
    if (!step.validationRules.some((rule) => rule.kind === "manual")) {
      errors.push(`步骤 ${step.id} 缺少人工确认规则。`);
    }
    for (const ruleId of step.completion.recommendedRuleIds) {
      if (!ruleIds.has(ruleId)) errors.push(`步骤 ${step.id} 引用了不存在的完成规则：${ruleId}`);
    }

    const zoneIds = new Set<string>();
    for (const zone of step.targetZones) {
      if (zoneIds.has(zone.id)) errors.push(`步骤 ${step.id} 的目标区域 ID 重复：${zone.id}`);
      zoneIds.add(zone.id);
      if (!zone.label.trim()) errors.push(`目标区域 ${zone.id} 缺少可访问名称。`);
      if (!zone.anchorIds.length || zone.anchorIds.some((anchor) => !Number.isInteger(anchor) || anchor < 0 || anchor > 477)) {
        errors.push(`目标区域 ${zone.id} 包含无效的 Face Landmarker 锚点。`);
      }
    }
    for (const rule of step.validationRules) {
      for (const zoneId of rule.targetZoneIds ?? []) {
        if (!zoneIds.has(zoneId)) errors.push(`规则 ${rule.id} 引用了不存在的目标区域：${zoneId}`);
      }
    }
  }
  return errors;
}

export function isRoutineApproved(routine: RoutineSpec): boolean {
  return (
    routine.expertReview.status === "approved" &&
    routine.steps.every((step) => step.expertReview.status === "approved")
  );
}
