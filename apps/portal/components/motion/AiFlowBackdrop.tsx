import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";

/**
 * Fundo "dados em treino" da seção de IA: trilhas de circuito (PCB) com
 * blocos percorrendo cada trilha da esquerda para a direita.
 *
 * Cada bloco entra vazado (dado bruto), recebe um núcleo dourado e um anel
 * de pulso ao cruzar o meio do caminho (processamento) e segue até a saída
 * já "treinado".
 *
 * - 100% decorativo (`aria-hidden`), sem interação (`pointer-events-none`).
 * - Determinístico no SSR (sem `Math.random`) — sem divergência de hidratação.
 * - Traços em SVG esticado (`preserveAspectRatio="none"`) + keyframes em
 *   `cqw`/`cqh` (container units): trilhas e blocos permanecem alinhados em
 *   qualquer proporção de tela. Pads/vias são HTML (sempre redondos).
 * - Só `transform`/`opacity` animam (compositor). Em `prefers-reduced-motion`
 *   e `forced-colors` a camada é ocultada via `globals.css`.
 * - Cores 100% em tokens do tema (`--accent`, `--accent-strong`, `--bg-1`),
 *   então funciona igualmente no claro e no escuro.
 */

type Point = readonly [number, number];

const VIEW_W = 1440;
const VIEW_H = 1600;

interface CircuitRoute {
  points: Point[];
  duration: number;
  blocks: Array<{ size: number; wide?: boolean }>;
}

const ROUTES: CircuitRoute[] = [
  {
    points: [[-60, 140], [260, 140], [320, 200], [760, 200], [820, 140], [1500, 140]],
    duration: 28,
    blocks: [{ size: 18 }, { size: 24 }],
  },
  {
    points: [[-60, 320], [180, 320], [240, 260], [520, 260], [600, 340], [900, 340], [960, 280], [1500, 280]],
    duration: 26,
    blocks: [{ size: 22, wide: true }, { size: 16 }],
  },
  {
    points: [[-60, 500], [360, 500], [420, 560], [700, 560], [780, 480], [1120, 480], [1180, 540], [1500, 540]],
    duration: 31,
    blocks: [{ size: 20 }, { size: 28 }],
  },
  {
    points: [[-60, 700], [120, 700], [200, 620], [460, 620], [540, 700], [980, 700], [1060, 780], [1280, 780], [1340, 720], [1500, 720]],
    duration: 24,
    blocks: [{ size: 26 }, { size: 18 }],
  },
  {
    points: [[-60, 920], [300, 920], [300, 880], [620, 880], [700, 960], [1040, 960], [1100, 900], [1500, 900]],
    duration: 27,
    blocks: [{ size: 22 }, { size: 16 }],
  },
  {
    points: [[-60, 1130], [240, 1130], [320, 1050], [600, 1050], [680, 1130], [900, 1130], [980, 1210], [1200, 1210], [1280, 1130], [1500, 1130]],
    duration: 29,
    blocks: [{ size: 24 }, { size: 20, wide: true }],
  },
  {
    points: [[-60, 1330], [420, 1330], [480, 1390], [780, 1390], [840, 1330], [1180, 1330], [1240, 1390], [1500, 1390]],
    duration: 25,
    blocks: [{ size: 18, wide: true }, { size: 28 }],
  },
  {
    points: [[-60, 1510], [200, 1510], [260, 1450], [560, 1450], [640, 1530], [960, 1530], [1040, 1450], [1280, 1450], [1340, 1510], [1500, 1510]],
    duration: 33,
    blocks: [{ size: 24 }, { size: 20 }],
  },
];

/** Ramais verticais (x, yInicio, yFim) saindo das trilhas — viram via + pad. */
const BRANCHES: Array<readonly [number, number, number]> = [
  // rota 0
  [400, 200, 232], [620, 200, 164], [1000, 140, 176], [1220, 140, 108],
  // rota 1
  [120, 320, 354], [360, 260, 226], [700, 340, 378], [1080, 280, 246], [1320, 280, 314],
  // rota 2
  [200, 500, 466], [520, 560, 598], [880, 480, 442], [1040, 480, 516], [1340, 540, 574],
  // rota 3
  [80, 700, 738], [320, 620, 578], [740, 700, 662], [1140, 780, 816], [1410, 720, 686],
  // rota 4
  [160, 920, 954], [440, 880, 842], [820, 960, 998], [1240, 900, 934],
  // rota 5
  [120, 1130, 1094], [440, 1050, 1012], [800, 1130, 1164], [1090, 1210, 1246], [1380, 1130, 1100],
  // rota 6
  [220, 1330, 1296], [600, 1390, 1424], [1000, 1330, 1296], [1370, 1390, 1422],
  // rota 7
  [120, 1510, 1474], [400, 1450, 1416], [800, 1530, 1564], [1160, 1450, 1414], [1410, 1510, 1544],
];

const PATHS = ROUTES.map((route) =>
  route.points
    .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`)
    .join(" ")
);

/**
 * Keyframes de deslocamento por rota: uma parada por vértice, com percentual
 * proporcional à distância percorrida (velocidade constante). Coordenadas
 * convertidas para `cqw`/`cqh` para casar com o SVG esticado.
 */
const ROUTE_KEYFRAMES = ROUTES.map((route, ri) => {
  const cumulative: number[] = [0];
  let total = 0;
  for (let i = 1; i < route.points.length; i++) {
    const [x0, y0] = route.points[i - 1];
    const [x1, y1] = route.points[i];
    total += Math.hypot(x1 - x0, y1 - y0);
    cumulative.push(total);
  }
  const frames = route.points
    .map(([x, y], i) => {
      const pct = (cumulative[i] / total) * 100;
      const tx = ((x / VIEW_W) * 100).toFixed(3);
      const ty = ((y / VIEW_H) * 100).toFixed(3);
      return `${pct.toFixed(2)}%{transform:translate3d(${tx}cqw,${ty}cqh,0)}`;
    })
    .join("");
  return `@keyframes ai-route-${ri}{${frames}}`;
}).join("\n");

const keyframesCss = `
${ROUTE_KEYFRAMES}
@keyframes ai-flow-process {
  0%, 41% { opacity: 0; transform: scale(0.6); }
  48% { opacity: 1; transform: scale(1.35); }
  54% { opacity: 0.95; transform: scale(1); }
  100% { opacity: 0.95; transform: scale(1); }
}
@keyframes ai-flow-ring {
  0%, 43% { opacity: 0; transform: scale(1); }
  48% { opacity: 0.9; transform: scale(1.35); }
  55% { opacity: 0; transform: scale(1.9); }
  100% { opacity: 0; transform: scale(1.9); }
}
`;

export function AiFlowBackdrop({ className }: { className?: string }) {
  return (
    <div className={cn("ai-flow", className)} aria-hidden="true">
      <style>{keyframesCss}</style>

      <svg
        className="ai-flow-svg"
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {PATHS.map((d, i) => (
          <path key={`trace-${i}`} className="ai-circuit-trace" d={d} vectorEffect="non-scaling-stroke" />
        ))}
        {BRANCHES.map(([x, y0, y1], i) => (
          <path
            key={`branch-${i}`}
            className="ai-circuit-branch"
            d={`M${x} ${y0}V${y1}`}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>

      {BRANCHES.map(([x, y0, y1], i) => (
        <span key={`node-${i}`}>
          <span
            className="ai-circuit-via"
            style={{ left: `${((x / VIEW_W) * 100).toFixed(3)}%`, top: `${((y0 / VIEW_H) * 100).toFixed(3)}%` }}
          />
          <span
            className="ai-circuit-pad"
            style={{ left: `${((x / VIEW_W) * 100).toFixed(3)}%`, top: `${((y1 / VIEW_H) * 100).toFixed(3)}%` }}
          />
        </span>
      ))}

      {ROUTES.flatMap((route, ri) =>
        route.blocks.map((block, bi) => {
          const height = block.size;
          const width = block.wide ? Math.round(block.size * 1.55) : block.size;
          const delay = -(
            (bi / route.blocks.length + ri * 0.09) *
            route.duration
          );
          return (
            <span
              key={`block-${ri}-${bi}`}
              className="ai-flow-block"
              style={
                {
                  width: `${width}px`,
                  height: `${height}px`,
                  marginLeft: `${-width / 2}px`,
                  marginTop: `${-height / 2}px`,
                  borderRadius: `${Math.max(3, Math.round(height * 0.16))}px`,
                  "--route": `ai-route-${ri}`,
                  "--dur": `${route.duration}s`,
                  "--delay": `${delay.toFixed(2)}s`,
                } as CSSProperties
              }
            />
          );
        })
      )}
    </div>
  );
}
