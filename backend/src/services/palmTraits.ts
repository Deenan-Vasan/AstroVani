type LineId = 'heart_line' | 'head_line' | 'life_line' | 'fate_line';
type Line = {
  id: LineId;
  name: string;
  status: 'detected' | 'approximate' | 'not_clear';
  observation?: string;
  points: Array<[number, number]>;
};

/** Moving-average smoothing (endpoints kept) so tracker jitter is not read as shape. */
function smooth(points: Line['points'], radius = 2): Line['points'] {
  return points.map((p, i) => {
    if (i === 0 || i === points.length - 1) return p;
    const lo = Math.max(0, i - radius), hi = Math.min(points.length - 1, i + radius);
    let x = 0, y = 0;
    for (let j = lo; j <= hi; j++) { x += points[j][0]; y += points[j][1]; }
    const n = hi - lo + 1;
    return [x / n, y / n] as [number, number];
  });
}

/** Straight-line span, path/span ratio (1 = straight) and the count of large bends. */
function shape(rawPoints: Line['points']) {
  if (rawPoints.length < 4) return undefined;
  const points = smooth(smooth(rawPoints));
  let path = 0;
  for (let i = 1; i < points.length; i++) path += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  const first = points[0], last = points[points.length - 1];
  const span = Math.hypot(last[0] - first[0], last[1] - first[1]);
  if (span < 0.05) return undefined;
  // A "bend" is a reversal whose swing from the previous extreme is large (hysteresis),
  // so small wiggles from path tracking never count.
  const horizontal = Math.abs(last[0] - first[0]) >= Math.abs(last[1] - first[1]);
  const values = points.map(p => (horizontal ? p[1] : p[0]));
  const SWING = 0.04;
  let bends = 0, extreme = values[0], dir = 0;
  for (const v of values) {
    if (dir >= 0 && v > extreme) { extreme = v; dir = 1; }
    else if (dir <= 0 && v < extreme) { extreme = v; dir = -1; }
    else if (dir === 1 && extreme - v >= SWING) { bends++; dir = -1; extreme = v; }
    else if (dir === -1 && v - extreme >= SWING) { bends++; dir = 1; extreme = v; }
  }
  return { span, curl: path / span, turns: bends };
}

const MEANING: Record<string, { long: string; short: string; curved: string; straight: string }> = {
  heart_line: {
    long: 'traditionally read as an expressive, open emotional style',
    short: 'traditionally read as a more reserved, private way of showing feeling',
    curved: 'often linked to warmth and openness in relationships',
    straight: 'often linked to a measured, practical approach to relationships'
  },
  head_line: {
    long: 'traditionally read as thorough, far-sighted thinking',
    short: 'traditionally read as quick, direct decision-making',
    curved: 'often linked to imagination and flexible thinking',
    straight: 'often linked to a logical, analytical thinking style'
  },
  life_line: {
    long: 'traditionally read as steady energy and resilience (never as lifespan)',
    short: 'traditionally read as a more variable energy rhythm (never as lifespan)',
    curved: 'a wide arc is traditionally read as vitality and enthusiasm',
    straight: 'a flatter path is traditionally read as a calmer, reserved energy'
  },
  fate_line: {
    long: 'traditionally read as a strong sense of direction',
    short: 'traditionally read as a path shaped by changes and choices',
    curved: 'often linked to shifts of direction in work',
    straight: 'often linked to a steady, consistent working path'
  }
};

/**
 * One specific sentence describing the traced path of a line, with the matching
 * traditional meaning. Only for lines that were actually traced; returns undefined
 * when the trace is too thin to describe honestly.
 */
export function palmLineSpecifics(line: Line): string | undefined {
  if (line.status !== 'detected' && line.status !== 'approximate') return undefined;
  const s = shape(line.points);
  const meaning = MEANING[line.id];
  if (!s || !meaning) return undefined;

  const lengthScale = line.id === 'life_line' || line.id === 'fate_line' ? s.span / 0.55 : s.span / 0.62;
  const long = lengthScale >= 0.9, short = lengthScale < 0.62;
  const curved = s.curl >= 1.16;
  const straight = s.curl < 1.07;
  const parts: string[] = [];
  parts.push(long ? 'long' : short ? 'short' : 'medium-length');
  parts.push(curved ? 'noticeably curved' : straight ? 'fairly straight' : 'gently curved');
  // Only a clearly traced line with several large bends is called wavy.
  if (line.status === 'detected' && s.turns >= 3) parts.push('wavy');

  const meanings = [long ? meaning.long : short ? meaning.short : '', curved ? meaning.curved : straight ? meaning.straight : '']
    .filter(Boolean);
  const reading = meanings.length ? ` In palmistry this is ${meanings.join('; ')}.` : '';
  const morphology = line.observation && line.observation !== 'indeterminate' ? ` It looks ${line.observation}.` : '';
  return `Your ${line.name.toLowerCase()} ${line.status === 'approximate' ? 'appears' : 'traces'} as ${parts.join(', ')}.${morphology}${reading}`;
}
