import { memo } from 'react';
import Svg, { Line, Path } from 'react-native-svg';

/** Off-white used for the mark on its sage tile in every theme (dark-mode `warm`). */
export const MONOGRAM_ON_SAGE = '#F0EDE8';

interface Props {
  /** Rendered width in dp. Height follows the 120:140 aspect ratio. */
  size?: number;
  color?: string;
  /** Visible stroke thickness in dp, independent of `size`. */
  strokeDp?: number;
}

// The glyph spans x 32–96 / y 14–126 inside the original 120×140 artboard, so a
// 0-based viewBox renders it 4 units right of centre. Shifting the viewBox by 4
// centres it optically inside a square tile.
const VIEWBOX = '4 0 120 140';

function PCMonogram({ size = 32, color = MONOGRAM_ON_SAGE, strokeDp = 1.5 }: Props) {
  // Convert the requested on-screen thickness into viewBox units so the mark
  // never collapses to a hairline at small sizes (the old fixed 2.2 units
  // rendered ~0.6dp at the login size).
  const strokeWidth = (strokeDp * 120) / size;

  return (
    <Svg
      width={size}
      height={size * (140 / 120)}
      viewBox={VIEWBOX}
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
    >
      <Line x1="32" y1="14" x2="32" y2="126" />
      <Path d="M32 24 H78 a18 18 0 0 1 18 18 v0 a18 18 0 0 1 -18 18 H32" />
      <Path d="M32 60 H72 a14 14 0 0 1 14 14 v0 a14 14 0 0 1 -14 14 H32" />
      <Line x1="32" y1="100" x2="64" y2="100" />
    </Svg>
  );
}

export default memo(PCMonogram);
