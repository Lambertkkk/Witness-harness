/**
 * The grid constitution lives in L1 (`src/ui/primitives/Surface.tsx`).
 *
 * This file keeps the original names working so existing call sites read the
 * same as before — one implementation, two spellings, no drift.
 */
export {
  Gutter,
  Surface,
  Surface as Column,
  SurfaceBody,
  SurfaceBody as ColumnBody,
  SurfaceFoot,
  SurfaceFoot as ColumnFoot,
  SurfaceHead,
  SurfaceHead as ColumnHead,
} from "../../ui/primitives/Surface";
