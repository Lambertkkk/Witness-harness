/**
 * The ring lives in L2 (`src/ui/composites/UsageMeter.tsx`) so it shares one
 * SVG, one easing and one threshold colour with the progress ring primitive.
 * This alias keeps the original import path working.
 */
export { UsageMeter as UsageRing } from "../../ui/composites/UsageMeter";
