// Explicit exception to the real-capability gate: these screens are presentation only.
export const AI_ML_DEMOS=Object.freeze({});
export const isAiMlDemo=route=>Object.hasOwn(AI_ML_DEMOS,route);
