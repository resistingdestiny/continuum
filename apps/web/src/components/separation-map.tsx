/**
 * Static map of who can do what. Identity, capital and execution are separate
 * nodes; edges show the only powers each role has over the vault.
 */
type NodeSpec = {
  x: number;
  y: number;
  w: number;
  title: string;
  sub: string;
  tag: string;
  color: string;
};

const nodes: Record<string, NodeSpec> = {
  owner: { x: 255, y: 16, w: 170, title: "Owner", sub: "recovery authority", tag: "COLD", color: "#a78bfa" },
  ens: { x: 8, y: 170, w: 170, title: "ENS name", sub: "identity on Sepolia", tag: "IDENTITY", color: "#6cb2ff" },
  vault: { x: 255, y: 170, w: 170, title: "Vault", sub: "capital on Hedera", tag: "FUNDS", color: "#e9eef5" },
  exec: { x: 502, y: 170, w: 170, title: "Execution key", sub: "hot, replaceable", tag: "HOT", color: "#3ddc97" },
  guard: { x: 255, y: 324, w: 170, title: "Continuum", sub: "guardian key", tag: "GUARDIAN", color: "#5b9bff" },
};

const H = 62;

function Node({ n }: { n: NodeSpec }) {
  const tagW = n.tag.length * 6.6 + 12;
  return (
    <g>
      <rect x={n.x} y={n.y} width={n.w} height={H} rx="8" fill="#0f1621" stroke="#283344" />
      <rect x={n.x} y={n.y + 8} width="3" height={H - 16} rx="1.5" fill={n.color} />
      <circle cx={n.x + 22} cy={n.y + 24} r="5" fill={n.color} opacity="0.9" />
      <circle cx={n.x + 22} cy={n.y + 24} r="9.5" fill="none" stroke={n.color} opacity="0.35" />
      <text x={n.x + 39} y={n.y + 29} fill="#e9eef5" fontSize="15" fontWeight="600">
        {n.title}
      </text>
      <text x={n.x + 15} y={n.y + 50} fill="#8090a6" fontSize="12" fontFamily="var(--font-mono)">
        {n.sub}
      </text>
      <rect x={n.x + n.w - tagW - 10} y={n.y - 8} width={tagW} height="16" rx="4" fill="#06080c" stroke={n.color} strokeOpacity="0.5" />
      <text
        x={n.x + n.w - 10 - tagW / 2}
        y={n.y + 3.5}
        fill={n.color}
        fontSize="9.5"
        fontWeight="700"
        letterSpacing="0.08em"
        textAnchor="middle"
      >
        {n.tag}
      </text>
    </g>
  );
}

function EdgeLabel({ x, y, text, color }: { x: number; y: number; text: string; color: string }) {
  const w = text.length * 7.2 + 16;
  return (
    <g>
      <rect x={x - w / 2} y={y - 10} width={w} height="20" rx="4" fill="#06080c" stroke="#1b2330" />
      <text x={x} y={y + 4} fill={color} fontSize="12" textAnchor="middle" fontFamily="var(--font-mono)">
        {text}
      </text>
    </g>
  );
}

export function SeparationMap() {
  const o = nodes.owner;
  const v = nodes.vault;
  const e = nodes.exec;
  const g = nodes.guard;
  const n = nodes.ens;
  const midY = v.y + H / 2;
  return (
    <figure className="relative">
      <svg viewBox="0 0 680 400" className="h-auto w-full" role="img" aria-labelledby="sepmap-title sepmap-desc">
        <title id="sepmap-title">Who can do what</title>
        <desc id="sepmap-desc">
          The owner has full control of the vault. Continuum&apos;s guardian key can freeze the vault or replace its
          execution key. The execution key can pay allowlisted recipients within the vault&apos;s limits. The ENS name
          on Sepolia carries the identity, kept separate from the vault.
        </desc>
        <defs>
          <marker id="arrow-accent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0 0 10 5 0 10z" fill="#5b9bff" />
          </marker>
          <marker id="arrow-violet" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0 0 10 5 0 10z" fill="#a78bfa" />
          </marker>
          <marker id="arrow-green" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0 0 10 5 0 10z" fill="#3ddc97" />
          </marker>
          <marker id="arrow-blue-unused" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0 0 10 5 0 10z" fill="#6cb2ff" />
          </marker>
        </defs>

        {/* owner to vault: full control */}
        <path
          className="edge-draw"
          d={`M${o.x + o.w / 2} ${o.y + H} L${v.x + v.w / 2} ${v.y - 2}`}
          stroke="#a78bfa"
          strokeWidth="1.6"
          fill="none"
          markerEnd="url(#arrow-violet)"
        />
        {/* guardian to vault: freeze or replace the key */}
        <path
          className="edge-draw"
          d={`M${g.x + g.w / 2} ${g.y} L${v.x + v.w / 2} ${v.y + H + 2}`}
          stroke="#5b9bff"
          strokeWidth="1.6"
          strokeDasharray="5 4"
          fill="none"
          markerEnd="url(#arrow-accent)"
        />
        {/* execution key to vault: capped payments */}
        <path
          className="edge-draw"
          d={`M${e.x} ${midY} L${v.x + v.w + 2} ${midY}`}
          stroke="#3ddc97"
          strokeWidth="1.6"
          fill="none"
          markerEnd="url(#arrow-green)"
        />
        {/* ENS and vault are separate systems */}
        <path d={`M${n.x + n.w} ${midY} L${v.x} ${midY}`} stroke="#283344" strokeWidth="1.2" strokeDasharray="1 5" />

        {Object.values(nodes).map((node) => (
          <Node key={node.title} n={node} />
        ))}

        <EdgeLabel x={v.x + v.w / 2 + 70} y={(o.y + H + v.y) / 2} text="full control" color="#a78bfa" />
        <EdgeLabel x={v.x + v.w / 2 - 92} y={(g.y + v.y + H) / 2} text="freeze, replace key" color="#5b9bff" />
        <EdgeLabel x={(e.x + v.x + v.w) / 2} y={v.y + H + 30} text="pay within limits" color="#3ddc97" />
        <EdgeLabel x={(n.x + n.w + v.x) / 2} y={v.y - 30} text="kept separate" color="#8090a6" />
      </svg>
    </figure>
  );
}
