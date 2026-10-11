import { config } from '../kite/config';
import { restSail, sailPath } from '../kite/sail';
import { kiteSizes, type KiteSize } from '../../shared/release';

/** Static, one CSS pixel per kite unit: compare the silhouette at the selected desktop size. */
export function KiteShapeComparison({ size }: { size: KiteSize }) {
  return <details className="kite-shape-comparison">
    <summary>Compare kite shapes</summary>
    <p>Both previews use your Kite size and color. Look at them at normal screen zoom: which is easier to spot without distracting you?</p>
    <div className="kite-shape-options">
      {(['Current shape', 'Simpler diamond'] as const).map((label, index) => <figure key={label}>
        <svg width="88" height="88" viewBox="-44 -32 88 88" role="img" aria-label={`${label}, ${size} size`}>
          <g transform={`scale(${kiteSizes[size]}) rotate(${config.baseAngle})`}>
            <path className="shape-sail" d={index ? 'M0 -10 L8 0 L0 10 L-8 0 Z' : sailPath(restSail)} />
            {config.tailDots.map(dot => <rect className="shape-tail" key={dot.y} x={dot.x - dot.size / 2} y={dot.y - dot.size / 2} width={dot.size} height={dot.size} rx={dot.size * .2} />)}
          </g>
        </svg>
        <figcaption>{label}</figcaption>
      </figure>)}
    </div>
    <p>This is a preview for comparison. Your desktop kite still uses the current shape.</p>
  </details>;
}
