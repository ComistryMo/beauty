import type { ExpertReview, RoutineSpec, StepSpec, TargetZone, ValidationRule } from "./types";
import fixedSpeech from "./fixed-speech.json";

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
    interactionPoint: "thumb_index_midpoint",
    visualCue: "brow_sweep"
  },
  {
    id: "brow-user-right",
    label: "右眉建议区域",
    side: "user_right",
    kind: "eyebrow",
    anchorIds: [70, 63, 105, 66, 107],
    interactionPoint: "thumb_index_midpoint",
    visualCue: "brow_sweep"
  }
];

const cheekZones: TargetZone[] = [
  {
    id: "cheek-user-left",
    label: "左侧腮红建议区域",
    side: "user_left",
    kind: "cheek",
    anchorIds: [345, 346, 347],
    interactionPoint: "index_fingertip",
    visualCue: "blush_blend"
  },
  {
    id: "cheek-user-right",
    label: "右侧腮红建议区域",
    side: "user_right",
    kind: "cheek",
    anchorIds: [116, 117, 118],
    interactionPoint: "index_fingertip",
    visualCue: "blush_blend"
  }
];

const lipZone: TargetZone = {
  id: "lips-center",
  label: "唇部建议区域",
  side: "center",
  kind: "lips",
  anchorIds: [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95],
  interactionPoint: "thumb_index_midpoint",
  visualCue: "lip_center_out"
};

const steps: StepSpec[] = [
  {
    id: "prepare",
    order: 1,
    phase: "preparation",
    title: "准备与安全",
    instruction: "请先洗净双手，并把常用产品放在顺手的位置。皮肤如有破损或不适，请暂停化妆。",
    caption: "清洁双手，确认皮肤舒适，再开始。",
    coachMessage: "不用着急，准备好再开始。今天的节奏由你决定。",
    ttsText: fixedSpeech.steps.prepare,
    capabilityIds: ["caption.show", "tts.speak", "gesture.next", "session.userConfirm"],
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
    coachMessage: "真实皮肤本来就有纹理，薄薄一层也很好看。",
    ttsText: fixedSpeech.steps.base,
    capabilityIds: ["caption.show", "tts.speak", "gesture.next", "session.userConfirm"],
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
    coachMessage: "两边不必一模一样，保留自己的眉形就很好。",
    actionCues: ["沿眉形轻扫", "稀疏处少量补", "眉尾轻轻收细"],
    ttsText: fixedSpeech.steps.brow,
    capabilityIds: ["caption.show", "tts.speak", "face.targetZones", "hand.zoneObservation", "gesture.next", "session.userConfirm"],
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
    coachMessage: "少一点、慢一点，颜色停在哪里由你决定。",
    actionCues: ["笑肌轻点少量", "向外上方拍开", "不够再叠一层"],
    ttsText: fixedSpeech.steps.blush,
    capabilityIds: ["caption.show", "tts.speak", "face.targetZones", "hand.zoneObservation", "gesture.next", "session.userConfirm"],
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
    coachMessage: "选让自己舒服的颜色就好，没有必须追赶的流行。",
    actionCues: ["从唇中间落色", "向左右薄薄带开", "抿唇后再补边缘"],
    ttsText: fixedSpeech.steps.lip,
    capabilityIds: ["caption.show", "tts.speak", "face.targetZones", "hand.zoneObservation", "gesture.next", "session.userConfirm"],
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
    coachMessage: "完成到这里已经很棒；化妆不是考试，也不需要和任何人比较。",
    ttsText: fixedSpeech.steps.review,
    capabilityIds: ["caption.show", "tts.speak", "session.userConfirm"],
    completionText: "完成教程",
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
  id: fixedSpeech.routineId,
  version: fixedSpeech.routineVersion,
  locale: "zh-CN",
  title: "自然气色妆",
  description: "一套适合化妆新手、可随时暂停或跳过、以舒适和自主为先的六步自然妆教程。",
  intendedAudience: ["化妆新手", "需要大字或字幕的用户", "手部操作不便用户"],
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

type StepTextOverride = Partial<Pick<StepSpec, "title" | "instruction" | "caption" | "coachMessage" | "ttsText">> & {
  actionCues?: string[];
};

function createRoutineVariant(config: {
  id: string;
  title: string;
  description: string;
  estimatedMinutes: [number, number];
  requiredItems: string[];
  stepText: Partial<Record<StepSpec["phase"], StepTextOverride>>;
}): RoutineSpec {
  const variant = structuredClone(naturalGlowRoutine);
  variant.id = config.id;
  variant.version = "1.0.0";
  variant.title = config.title;
  variant.description = config.description;
  variant.estimatedMinutes = config.estimatedMinutes;
  variant.requiredItems = [...config.requiredItems];
  variant.steps = variant.steps.map((step) => {
    const override = config.stepText[step.phase];
    return override ? { ...step, ...override } : step;
  });
  return variant;
}

export const clearCommuteRoutine = createRoutineVariant({
  id: "clear-commute-v1",
  title: "清透通勤妆",
  description: "轻薄底妆、干净眉形和低饱和气色，适合上课、上班或想快速出门时。",
  estimatedMinutes: [7, 10],
  requiredItems: ["个人常用底妆", "眉笔或眉粉", "膏状腮红", "个人唇部产品", "纸巾"],
  stepText: {
    base: {
      title: "轻薄持妆底妆",
      instruction: "底妆先放在面中，薄薄拍向外侧；鼻翼和嘴角只用工具上的余量，避免越叠越厚。",
      caption: "面中少量落妆，向外拍薄，边角只用余量。",
      coachMessage: "先薄后补会更从容，能看见一点真实皮肤也很自然。",
      ttsText: "第二步，轻薄持妆底妆。底妆先放在面中，薄薄拍向外侧；鼻翼和嘴角只用工具上的余量。"
    },
    eyebrow: {
      title: "利落自然眉",
      instruction: "先补眉中稀疏处，再顺着毛流轻扫到眉尾；最后用眉刷或余粉柔化眉头。",
      caption: "先补空缺，再收眉尾，眉头保持轻柔。",
      coachMessage: "线条干净就够了，不需要反复描到完全对称。",
      actionCues: ["眉中补空缺", "顺毛流收眉尾", "余粉柔化眉头"],
      ttsText: "第三步，利落自然眉。先补眉中稀疏处，再顺着毛流轻扫到眉尾；最后柔化眉头。"
    },
    blush: {
      title: "清透气色腮红",
      instruction: "把少量腮红点在笑肌偏上位置，再向外上方短距离拍开；先停下来看看，再决定是否叠加。",
      caption: "笑肌偏上少量点开，向外上方拍匀。",
      coachMessage: "第一层看起来很淡也没关系，日常妆留一点呼吸感更轻松。",
      actionCues: ["偏上轻点", "向外上拍开", "停下再看是否叠加"],
      ttsText: "第四步，清透气色腮红。少量点在笑肌偏上，再向外上方短距离拍开。"
    },
    lip: {
      title: "通勤柔雾唇",
      instruction: "从唇中间薄薄上色，再带到两侧；用纸巾轻按一次，想更显色时只补唇中。",
      caption: "薄涂全唇，轻按一次，需要时只补唇中。",
      coachMessage: "清爽、舒服就是这一步的完成标准。",
      actionCues: ["唇中薄涂", "向两侧带开", "轻按后按需补色"],
      ttsText: "第五步，通勤柔雾唇。从唇中间薄薄上色，再带到两侧；轻按后按需要补色。"
    }
  }
});

export const softDateRoutine = createRoutineVariant({
  id: "soft-date-v1",
  title: "温柔约会妆",
  description: "柔和眉形、通透红润感和有光泽的唇妆，适合约会、聚餐和轻松拍照。",
  estimatedMinutes: [10, 14],
  requiredItems: ["个人常用底妆", "眉笔或眉粉", "膏状腮红", "个人唇部产品或唇蜜"],
  stepText: {
    base: {
      title: "通透光泽底妆",
      instruction: "底妆仍然少量多次，先从面中拍开；容易干燥的位置不要来回摩擦，保留自然光泽。",
      caption: "少量多次轻拍，干燥处减少摩擦。",
      coachMessage: "光泽来自轻薄和舒适，不需要把皮肤遮得没有纹理。",
      ttsText: "第二步，通透光泽底妆。少量多次从面中拍开，干燥的位置不要来回摩擦。"
    },
    eyebrow: {
      title: "柔和舒展眉",
      instruction: "从眉中开始轻轻补色，顺着眉形扫向眉尾；眉尾不要下压，眉头只用余粉带过。",
      caption: "眉中起笔，眉尾轻收，眉头留淡。",
      coachMessage: "柔和比锋利更适合这套妆，两侧有一点不同也会很生动。",
      actionCues: ["眉中轻落笔", "舒展扫向眉尾", "余粉带过眉头"],
      ttsText: "第三步，柔和舒展眉。从眉中轻轻补色，顺着眉形扫向眉尾；眉头只用余粉带过。"
    },
    blush: {
      title: "红润融合腮红",
      instruction: "少量腮红点在笑肌上方，先原地拍匀，再向外上方晕开边缘；镜头里觉得淡时也先别急着加。",
      caption: "先拍匀中心，再向外上方柔化边缘。",
      coachMessage: "慢慢叠色会更容易掌控，你喜欢的红润程度才是标准。",
      actionCues: ["中心少量点色", "原地拍匀", "向外上柔化边缘"],
      ttsText: "第四步，红润融合腮红。少量点在笑肌上方，先拍匀中心，再向外上方晕开边缘。"
    },
    lip: {
      title: "水润饱满唇",
      instruction: "先给上下唇中间上色，再向嘴角薄薄带开；需要光泽时把唇蜜集中点在唇中，不必铺满。",
      caption: "唇中上色，向两侧带开，光泽集中在中间。",
      coachMessage: "留一点自然唇纹也很漂亮，舒适比厚涂更重要。",
      actionCues: ["上下唇中上色", "向嘴角薄带", "光泽只点唇中"],
      ttsText: "第五步，水润饱满唇。先给上下唇中间上色，再向嘴角薄薄带开；光泽集中点在唇中。"
    }
  }
});

export const glassSkinRoutine = createRoutineVariant({
  id: "glass-skin-v1",
  title: "清透水光基础妆",
  description: "用现有的底妆、眉、腮红和唇部引导保留自然光泽；不判断肤质，也不承诺生成特定妆效。",
  estimatedMinutes: [9, 13],
  requiredItems: ["日常保湿产品", "个人常用底妆", "眉粉或眉笔", "膏状腮红", "个人唇部产品或唇蜜"],
  stepText: {
    base: {
      title: "清透水光底妆",
      instruction: "先做好保湿，再用少量底妆从面中向外轻拍；容易干燥的地方保留一点自然光泽。",
      caption: "少量轻拍，保留自然光泽。",
      coachMessage: "水光不是把脸涂得很亮，舒服、轻薄就已经很好。",
      ttsText: "第二步，清透水光底妆。先做好保湿，再用少量底妆从面中向外轻拍。"
    },
    eyebrow: {
      title: "柔雾自然眉",
      instruction: "用眉粉顺着毛流轻扫，先补稀疏处，再把眉头带得更淡一些。",
      caption: "顺毛流轻扫，眉头保持柔和。",
      coachMessage: "眉色轻一点，整张脸会更有呼吸感。",
      actionCues: ["先补稀疏处", "顺毛流轻扫", "眉头带淡"],
      ttsText: "第三步，柔雾自然眉。用眉粉顺着毛流轻扫，先补稀疏处，再把眉头轻轻带淡。"
    },
    blush: {
      title: "透亮腮红",
      instruction: "把少量腮红点在笑肌偏上位置，原地拍匀后向外上方晕开。",
      caption: "中心拍匀，再向外上方晕开。",
      coachMessage: "第一层淡淡的就很好看，喜欢更明显再加一点。",
      actionCues: ["笑肌偏上点色", "原地拍匀", "向外上方晕开"],
      ttsText: "第四步，透亮腮红。把少量腮红点在笑肌偏上位置，原地拍匀后向外上方晕开。"
    },
    lip: {
      title: "水润玻璃唇",
      instruction: "先在唇中薄薄上色，再向两侧带开；唇蜜集中在唇中，不必涂满。",
      caption: "唇中上色，光泽集中在中间。",
      coachMessage: "留一点自己的唇纹，也会很自然。",
      actionCues: ["唇中薄涂", "向两侧带开", "光泽点在唇中"],
      ttsText: "第五步，水润玻璃唇。先在唇中薄薄上色，再向两侧带开；需要光泽时，只在唇中少量点涂唇蜜。"
    }
  }
});

export const smokyPartyRoutine = createRoutineVariant({
  id: "smoky-party-v1",
  title: "夜间氛围基础妆（LAB）",
  description: "用底妆、清晰眉形、偏上腮红和低饱和唇色营造夜间氛围；实验版不包含眼影、眼线或烟熏眼妆指导。",
  estimatedMinutes: [10, 15],
  requiredItems: ["个人常用底妆", "眉笔或眉粉", "膏状腮红", "低饱和唇部产品"],
  stepText: {
    base: {
      title: "平整持妆底妆",
      instruction: "用少量持妆底妆从面中向外拍开，眼周只用工具上的余量轻轻带过，避免反复叠加。",
      caption: "面中向外拍开，眼周只用余量轻带。",
      coachMessage: "派对妆也可以轻松完成，先薄后补更容易掌控。",
      ttsText: "第二步，平整持妆底妆。用少量底妆从面中向外拍开，眼周只用工具上的余量轻轻带过。"
    },
    eyebrow: {
      title: "清晰眉形",
      instruction: "先补眉中空缺，再顺着毛流收好眉尾；最后用工具上的余粉把边缘柔化。",
      caption: "补空缺、收眉尾、柔化边缘。",
      coachMessage: "眉形清楚就够了，不需要每一根都画得一样。",
      actionCues: ["补眉中空缺", "收好眉尾", "余粉柔化边缘"],
      ttsText: "第三步，清晰眉形。先补眉中空缺，再顺着毛流收好眉尾；最后用工具上的余粉柔化边缘。"
    },
    blush: {
      title: "夜色腮红",
      instruction: "腮红先少量点在颧骨偏上的位置，再向外上方晕开，让眉部轮廓和面部气色更协调。",
      caption: "颧骨偏上少量点色，向外上晕开。",
      coachMessage: "把颜色叠到自己喜欢的程度就好，镜头里的浓淡可以慢慢调整。",
      actionCues: ["颧骨偏上点色", "向外上晕开", "停下来再加"],
      ttsText: "第四步，夜色腮红。先少量点在颧骨偏上的位置，再向外上方晕开；停下来观察后再决定是否叠加。"
    },
    lip: {
      title: "低饱和唇妆",
      instruction: "先从唇中间上色，再向嘴角薄薄带开；想让眉形更突出时，唇色保持低饱和就好。",
      caption: "唇中起色，嘴角薄带，保持平衡。",
      coachMessage: "今天的重点由你决定，喜欢更亮或更淡都可以。",
      actionCues: ["唇中落色", "向嘴角带开", "按喜好调整"],
      ttsText: "第五步，低饱和唇妆。先从唇中间上色，再向嘴角薄薄带开；按自己的舒适度调整浓淡。"
    }
  }
});

export const creativeCosplayRoutine = createRoutineVariant({
  id: "creative-cosplay-v1",
  title: "角色氛围基础妆（LAB）",
  description: "只用现有的底妆、眉、腮红和唇部区域引导建立基础氛围；实验版不包含眼妆、面部彩绘或角色妆面还原。",
  estimatedMinutes: [12, 18],
  requiredItems: ["个人常用底妆", "眉笔或眉粉", "膏状腮红", "个人唇部产品"],
  stepText: {
    base: {
      title: "均匀基础底妆",
      instruction: "按自己的产品薄薄拍匀底妆；需要更高遮盖时分区域少量叠加，不要一次涂得太厚。",
      caption: "薄薄拍匀，局部少量叠加。",
      coachMessage: "想尝试新氛围，也要让皮肤保持舒适。",
      ttsText: "第二步，均匀基础底妆。薄薄拍匀，需要遮盖时分区域少量叠加。"
    },
    eyebrow: {
      title: "氛围感眉形",
      instruction: "顺着自己的眉形先补稀疏处，再轻轻调整眉峰和眉尾；不确定时先画淡，不遮盖或重塑原眉。",
      caption: "顺着原眉补色，再轻调眉峰和眉尾。",
      coachMessage: "灵感不等于复制，保留自己的眉形和舒适度就很好。",
      actionCues: ["先补稀疏处", "轻调眉峰眉尾", "先浅后深"],
      ttsText: "第三步，氛围感眉形。顺着自己的眉形先补稀疏处，再轻轻调整眉峰和眉尾；不确定时先画淡。"
    },
    blush: {
      title: "氛围感腮红",
      instruction: "把少量腮红点在两侧建议区域，再按想要的氛围向外上方轻拍；先完成薄薄一层，再决定是否叠加。",
      caption: "建议区域少量点色，向外上方轻拍。",
      coachMessage: "少量叠加更容易调整，颜色停在哪里由你决定。",
      actionCues: ["两侧少量点色", "向外上方轻拍", "观察后再叠加"],
      ttsText: "第四步，氛围感腮红。把少量腮红点在两侧建议区域，再向外上方轻拍；观察后再决定是否叠加。"
    },
    lip: {
      title: "氛围感唇色",
      instruction: "先勾出自己舒服的唇形，再在唇中上色；需要更强效果时分层叠加并及时停下来观察。",
      caption: "先定唇形，再分层叠色。",
      coachMessage: "整体氛围来自你喜欢的组合，不必为了像参考图而牺牲舒适。",
      actionCues: ["先定唇形", "唇中分层上色", "停下来观察"],
      ttsText: "第五步，氛围感唇色。先勾出自己舒服的唇形，再从唇中分层上色；每一层后停下来观察。"
    }
  }
});

/** The original three are kept as the compact curated set for compatibility. */
export const curatedRoutines: RoutineSpec[] = [naturalGlowRoutine, clearCommuteRoutine, softDateRoutine];

/** Full built-in library shown by the new home tab (six expert-reviewable drafts). */
export const allRoutines: RoutineSpec[] = [
  naturalGlowRoutine,
  clearCommuteRoutine,
  softDateRoutine,
  glassSkinRoutine,
  smokyPartyRoutine,
  creativeCosplayRoutine
];

export function validateRoutine(routine: RoutineSpec): string[] {
  const errors: string[] = [];
  if (routine.schemaVersion !== "1.0") errors.push("不支持的教程数据版本。");
  if (!routine.id.trim() || !routine.version.trim()) errors.push("教程必须包含 ID 和版本号。");
  if (!routine.expertReview.reviewerRole.trim()) errors.push("教程缺少专家审核角色。");
  if (routine.steps.length !== 6) errors.push("教程必须包含六个步骤。");
  if (!routine.requiredItems.length || routine.requiredItems.some((item) => !item.trim())) {
    errors.push("教程必须包含非空的所需用品清单。");
  }
  if (new Set(routine.requiredItems).size !== routine.requiredItems.length) {
    errors.push("教程的所需用品不能重复。");
  }
  const ids = new Set<string>();
  for (const [index, step] of routine.steps.entries()) {
    if (step.order !== index + 1) errors.push(`步骤 ${step.id} 的 order 不连续。`);
    if (ids.has(step.id)) errors.push(`步骤 ID 重复：${step.id}`);
    ids.add(step.id);
    if (!step.title.trim() || !step.instruction.trim() || !step.caption.trim() || !step.coachMessage.trim() || !step.ttsText.trim()) {
      errors.push(`步骤 ${step.id} 缺少指导文字、字幕或朗读文本。`);
    }
    const capabilities = new Set(step.capabilityIds);
    if (capabilities.size !== step.capabilityIds.length) errors.push(`步骤 ${step.id} 的能力 ID 重复。`);
    for (const required of ["caption.show", "tts.speak", "session.userConfirm"] as const) {
      if (!capabilities.has(required)) errors.push(`步骤 ${step.id} 缺少现有能力：${required}`);
    }
    if (step.targetZones.length && !capabilities.has("face.targetZones")) {
      errors.push(`步骤 ${step.id} 有目标区域但未声明 face.targetZones。`);
    }
    if (step.handTracking === "optional" && !capabilities.has("hand.zoneObservation")) {
      errors.push(`步骤 ${step.id} 使用手部观察但未声明 hand.zoneObservation。`);
    }
    if (!step.completion.allowSkip) errors.push(`步骤 ${step.id} 必须允许人工跳过。`);
    if (!step.safetyNotes.length) errors.push(`步骤 ${step.id} 缺少安全提示。`);
    if (!step.expertReview.reviewerRole.trim()) errors.push(`步骤 ${step.id} 缺少专家审核角色。`);
    if (step.actionCues && (step.actionCues.length > 3 || step.actionCues.some((cue) => !cue.trim()))) {
      errors.push(`步骤 ${step.id} 的动作提示必须为一至三条非空短句。`);
    }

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
      const expectedCue = zone.kind === "eyebrow"
        ? "brow_sweep"
        : zone.kind === "cheek"
          ? "blush_blend"
          : zone.kind === "lips"
            ? "lip_center_out"
            : undefined;
      if (zone.visualCue && zone.visualCue !== expectedCue) {
        errors.push(`目标区域 ${zone.id} 的动作提示与区域类型不匹配。`);
      }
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
