// Attention analysis: every step of a model's attention block — projections, indexer, core attention,
// cache update — with its FLOPs and the memory it moves under three assumptions:
//   naive     eager PyTorch (Hugging Face "eager" attention): every op reads its inputs from memory and
//             writes its output back, including the full score matrix; masked positions are still read
//   official  the model's own fused kernels (FlashAttention, FlashMLA, flash-linear-attention, …):
//             scores stay on chip; each kernel reads its inputs and writes its outputs once
//   bound     lower bound for the whole block: weights, the input activation, the cache and the block's
//             output each cross memory once; nothing in between does
// SOLAR 2.0.1 (docs/SOL_GUIDE.md) has two memory totals: unfused (every op's reads and writes, intermediates
// included) ~ our naive column, and fused = compulsory external I/O, each region once ~ our bound column.
// Its third model, fused_prefetched, is the same number as fused in 2.0.1. Our official column (per-kernel
// I/O of the real kernels) lies between the two and has no SOLAR counterpart.
// Compute: SOLAR prices contraction MACs only (softmax and other element-wise work are counted but not timed);
// steps with `mac: false` carry such work, and total.tc / s.fc hold the contraction FLOPs the roofline uses.
//
// One phase model covers prefill, decode, chunked prefill and speculative decoding: B sequences each add
// q new tokens to Lp cached ones (prefill: Lp = 0, q = S; decode: q = 1; speculative: q = drafts + 1).
//
// Every number is computed from the same formula tree that is displayed, so an equation and its result
// cannot disagree. Shapes come from the checkpoint's tensors (projections) and from model.compute
// (written by tools/compact.py): heads, head dims, which positions each query reads, cache size.
import { esc, fmtBytes } from "./format.js?v=7b4a54531e";
import { t } from "./i18n.js?v=7b4a54531e";
import { readsSum, fmtFlops as fmtF } from "./compute.js?v=7b4a54531e";
import { roofHtml, wireRoof } from "./roofline.js?v=7b4a54531e";
import { buildGraph } from "./graph.js?v=7b4a54531e";
import { Renderer } from "./render.js?v=7b4a54531e";
import { getLang } from "./i18n.js?v=7b4a54531e";

// ------------------------------------------------------------------ formula trees
// {t:"n",v} number · {t:"s",s,v} symbol with value · {t:"*",xs} · {t:"+",xs} · {t:"/",a,b} · {t:"ceil",a}
const fmtFlops = (v) => (v > 0 && v < 1e6 ? `${(v / 1e3).toPrecision(3)} KFLOP` : fmtF(v));
const N = (v) => ({ t: "n", v });
const S = (s, v) => ({ t: "s", s, v });
const M = (...xs) => ({ t: "*", xs: xs.filter(Boolean) });
const A = (...xs) => ({ t: "+", xs: xs.filter(Boolean) });
const D = (a, b) => ({ t: "/", a, b });
const CEIL = (a) => ({ t: "ceil", a });

export function ev(f) {
  switch (f.t) {
    case "n": case "s": return f.v;
    case "*": return f.xs.reduce((p, x) => p * ev(x), 1);
    case "+": return f.xs.reduce((p, x) => p + ev(x), 0);
    case "/": return ev(f.a) / ev(f.b);
    case "ceil": return Math.ceil(ev(f.a));
    default: return NaN;
  }
}

// MathML. Symbols are written "H_kv" (subscript after "_"); "L̄" etc. pass through.
const num = (v) => (Number.isInteger(v) ? v.toLocaleString("en-US") : (+v.toPrecision(4)).toLocaleString("en-US"));
function mi(s) {
  const [b, sub] = s.split("_");
  const bar = /\u0304$/.test(b), core = bar ? b.slice(0, -1) : b;
  let base = `<mi${core.length > 1 ? ' mathvariant="normal"' : ""}>${esc(core)}</mi>`;
  if (bar) base = `<mover accent="true">${base}<mo>¯</mo></mover>`;
  return sub ? `<msub>${base}<mi>${esc(sub)}</mi></msub>` : base;
}
function ml(f, subst, ctx = "") {
  const mo = (o) => `<mo>${o}</mo>`;
  const wrap = (s, need) => (need ? `${mo("(")}${s}${mo(")")}` : s);
  switch (f.t) {
    case "n": return `<mn>${num(f.v)}</mn>`;
    case "s": return subst ? `<mn>${num(f.v)}</mn>` : mi(f.s);
    case "*": return wrap(f.xs.map((x) => ml(x, subst, "*")).join(mo("·")), ctx === "/");
    case "+": return wrap(f.xs.map((x) => ml(x, subst, "+")).join(mo("+")), ctx === "*" || ctx === "/");
    case "/": return wrap(`${ml(f.a, subst, "/")}${mo("/")}${ml(f.b, subst, "/")}`, ctx === "*" || ctx === "/");
    case "ceil": return `${mo("⌈")}${ml(f.a, subst)}${mo("⌉")}`;
    default: return "";
  }
}
const math = (inner) => `<math display="inline">${inner}</math>`;
const eqHtml = (f) => math(ml(f, false));
const subHtml = (f) => math(ml(f, true));

// ------------------------------------------------------------------ inputs
const BYTES = { F8_E4M3: 1, F8_E5M2: 1, F8_E8M0: 1, I8: 1, U8: 1, BF16: 2, F16: 2, F32: 4 };
export const KINDS = {
  mha: "Softmax attention (MHA / GQA / MQA)", mfa: "Multi-matrix factorisation attention (MFA)",
  mla: "Multi-head latent attention (MLA)", ds4_attention: "DeepSeek-V4 attention (shared KV, compressed)",
  gated_deltanet: "Gated DeltaNet (linear)", gdp: "Gated DeltaProduct (linear)", kda: "Kimi delta attention (linear)",
  mamba2: "Mamba-2 (state space)", lightning_attention: "Lightning attention (linear)",
};
const LINEAR = new Set(["gated_deltanet", "gdp", "kda", "mamba2", "lightning_attention"]);
const KERNEL = {
  mha: "FlashAttention-2/3", mfa: "FlashAttention-2/3", ds4_attention: "DeepSeek-V4 sparse attention kernel",
  mla_absorbed: "FlashMLA (absorbed / MQA form)", mla_expanded: "FlashAttention on expanded heads",
  gated_deltanet: "flash-linear-attention (chunked)", kda: "flash-linear-attention (chunked)",
  gdp: "flash-linear-attention Gated DeltaNet kernels, one step per delta update (chunked)",
  lightning_attention: "Lightning attention (chunked)", mamba2: "mamba_ssm chunked scan",
};

// Attention kinds of a model: signatures that attend the same way share one entry.
export function attnKinds(model) {
  const c = model.compute;
  if (!c?.sigs) return [];
  const lang = model.structure.language;
  const out = new Map();
  for (const [key0, s] of Object.entries(c.sigs)) {
    const sid = s.of || key0;                              // later loop passes (GLM-5.4) reuse a layer type's weights
    const a = s.attn;
    if (!a || a.kind === "none" || !KINDS[a.kind]) continue;
    const sig = lang.signatures[sid];
    const mods = sig.blocks.filter((b) => b.slot === "mixer").flatMap((b) => b.modules || [])
      .filter((m) => !(a.pass && /\.indexer\./.test(m))).sort();
    const key = JSON.stringify([a, mods]);
    if (!out.has(key)) out.set(key, { key, attn: a, sid, sig, mods, n: 0, sids: [] });
    out.get(key).n += s.n;
    out.get(key).sids.push(sid);
  }
  return [...out.values()].map((k, i) => ({ ...k, id: String(i), label: kindLabel(k.attn) }));
}
function kindLabel(a) {
  const short = { mha: a.Hkv === 1 ? "MQA" : a.Hkv && a.Hkv < a.H ? "GQA" : "MHA", mfa: "MFA", mla: "MLA",
    ds4_attention: "V4 attention", gated_deltanet: "Gated DeltaNet", gdp: "Gated DeltaProduct", kda: "KDA", mamba2: "Mamba-2",
    lightning_attention: "Lightning" }[a.kind] || a.kind;
  const r = (a.reads || []).map((x) => (x.kind === "window" ? `window ${x.w}` : x.kind === "topk" ? `top-${x.k}${x.r > 1 ? ` of 1/${x.r}` : ""}`
    : x.kind === "ratio" ? `all 1/${x.r} compressed` : "full"));
  return [short, a.pass ? `loop pass ${a.pass}` : "", ...r, a.idx ? "indexer" : ""].filter(Boolean).join(" · ");
}

// 2-D weights of this attention block in the signature's first layer, in checkpoint order. Tensors of
// other parts (vision tower, MTP, draft model) share module names and are skipped by name. A module under a second
// ".N." (LongCat's two attention sublayers) appears once and is counted n_sub times by the caller.
const OTHER_PART = /(^|\.)(vision|visual|vit|audio|mtp|mtp_layers|draft|dfly_layers|speech)(\.|_)/;
function projections(model, kind) {
  const li = kind.sig.first_layer ?? 0;
  const hits = [];
  for (const [name, shape, dt, rng] of model.tensors || []) {
    if (!name.endsWith(".weight") || shape.length !== 2 || OTHER_PART.test(name) || /conv1d\.weight$/.test(name)) continue;   // [channels, kernel] convs are not projections
    const mod = kind.mods.find((m) => name.endsWith("." + m + ".weight"));
    if (!mod) continue;
    const lay = rng?.[0];                                   // ranges of the first ".N." = layer index
    if (lay && lay.length && !lay.some(([a, b]) => a <= li && li <= b)) continue;
    hits.push({ name: mod, out: shape[0], in: shape[1], b: BYTES[dt] || 2, dt, full: name, sub: /\.N\./.test(mod) });
  }
  const seen = new Set();                                  // one tensor per module
  return hits.filter((h) => (seen.has(h.name) ? false : seen.add(h.name)));
}

// ------------------------------------------------------------------ positions read
// For q queries at positions Lp+1 … Lp+q: the average number of positions each reads (L̄), the
// distinct positions read by all of them (U) and the positions an eager implementation touches (Sx).
function readStats(r, Lp, q) {
  const Le = Lp + q;
  const avg = (readsSum(r, Le) - readsSum(r, Lp)) / q;
  const sL = S("L_p", Lp), sq = S("q", q);
  let def = null, U, Sx;
  if (r.kind === "full") {
    def = A(sL, D(A(sq, N(1)), N(2)));
    U = Le; Sx = Le;
  } else if (r.kind === "window") {
    if (Lp + 1 >= r.w) def = S("w", r.w);
    U = Math.min(Le, r.w + q - 1); Sx = U;
  } else if (r.kind === "topk") {
    if ((Lp + 1) / r.r >= r.k) def = S("k", r.k);
    U = Math.min(Le / r.r, q * r.k); Sx = Le / r.r;
  } else if (r.kind === "ratio") {
    def = D(A(sL, D(A(sq, N(1)), N(2))), S("c", r.r));
    U = Le / r.r; Sx = U;
  }
  return { avg, def, U, Sx, r };
}
const readText = (r) => ({ full: "every earlier position (causal)", window: `the last ${r.w} positions`,
  topk: `the ${r.k} top-scored of ${r.r > 1 ? `the 1/${r.r} compressed` : "all"} positions`,
  ratio: `every compressed position (1 per ${r.r})` }[r.kind]);

// ------------------------------------------------------------------ the analysis
// opts: { B, q, Lp, kvBytes, mlaForm: "auto" | "expanded" | "absorbed", phase }
export function analyse(model, kind, opts) {
  const a = kind.attn;
  const { B, q, Lp } = opts;
  const Le = Lp + q;
  const sB = S("B", B), sq = S("q", q);
  const ba = S("b_a", 2), bkv = S("b_kv", opts.kvBytes), bs = S("b_s", 4), bl = S("b_l", 4);
  const sub = a.sub || 1;
  const nsub = sub > 1 ? S("n_sub", sub) : null;
  const d = a.d || model.config?.hidden;
  const sd = S("d", d);
  const steps = [];
  const notes = [];
  const symbols = [["B", B, "sequences in the batch"], ["q", q, "new tokens per sequence"], ["L_p", Lp, "tokens already cached per sequence"],
    ["d", d, "hidden size"], ["b_a", 2, "bytes per activation (BF16)"], ["b_kv", opts.kvBytes, "bytes per cached element"]];
  const sym = (s, v, what) => { if (!symbols.some(([x]) => x === s)) symbols.push([s, v, what]); return S(s, v); };

  // --- symbols for this kind
  let H, dk, dv, Hkv, mla = a.mla, absorbed = false;
  if (!LINEAR.has(a.kind)) {
    H = sym("H", a.H, "query heads");
    if (a.kind === "mla") {
      const auto = !!a.idx || q <= 8;        // DSA kernels run MLA in MQA (absorbed) form throughout
      absorbed = opts.mlaForm === "absorbed" || (opts.mlaForm !== "expanded" && auto);
      sym("r_kv", mla.r, "KV latent rank (cached)");
      if (mla.dr) sym("d_r", mla.dr, "RoPE dims per head (cached, shared by heads)");
      sym("d_n", mla.dn, "no-RoPE dims per query/key head");
      sym("d_v", mla.dv, "value dims per head");
      if (mla.rq) sym("r_q", mla.rq, "query latent rank");
      Hkv = S("H_kv", absorbed ? 1 : a.H);
    } else {
      dk = sym("d_k", a.dqk, "query/key dims per head");
      dv = a.shared_kv ? dk : sym("d_v", a.dv, "value dims per head");
      Hkv = sym("H_kv", a.Hkv || a.H, a.shared_kv ? "KV heads (keys = values)" : "KV heads");
    }
  }
  if (a.idx) { sym("H_I", a.idx.H, "indexer heads"); sym("d_I", a.idx.d, "indexer key dims"); }
  if (a.lin && a.kind === "mamba2") {
    sym("n_h", a.lin.nh, "SSM heads"); sym("d_k", a.lin.dk, "channels per head (P)"); sym("d_v", a.lin.dv, "state size per channel (N)");
    if (a.lin.ng) sym("n_g", a.lin.ng, "B/C groups");
  } else if (a.lin) {
    sym("n_h", a.lin.nh, "value heads (one state each)"); sym("d_k", a.lin.dk, "key dims per head"); sym("d_v", a.lin.dv, "value dims per head");
    if (a.lin.nk && a.lin.nk !== a.lin.nh) sym("n_k", a.lin.nk, "query/key heads");
    if (a.lin.nhh > 1) sym("n_hh", a.lin.nhh, "delta-rule steps per token (Householder factors)");
  }
  if (nsub) symbols.push(["n_sub", sub, "attention sublayers per layer"]);
  const SY = (s) => S(s, symbols.find(([x]) => x === s)?.[1]);

  // --- projections, from the checkpoint
  const role = (n) => (/(^|\.)(q_a_proj|wq_a)$/.test(n) ? 0 : /(^|\.)(q_b_proj|q_proj|wq|wq_b)$/.test(n) ? 1
    : /(^|\.)(kv_a_proj_with_mqa|k_proj|wkv|wk)$/.test(n) ? 2 : /(^|\.)v_proj$/.test(n) ? 3 : 4);
  const projs = projections(model, kind).sort((x, y) => role(x.name) - role(y.name));
  const dimExpr = dimMatcher(a, symbols, SY);
  let xRead = false;
  const finalRe = /(^|\.)(o_proj|out_proj|wo_b|wo|dense|o_b_proj)$/;
  const isIdx = (n) => /index/.test(n);
  const isKvb = (n) => a.kind === "mla" && /kv_b_proj$/.test(n);
  for (const p of projs) {
    if (isKvb(p.name)) continue;             // MLA's up-projection: handled with the core (form-dependent)
    const final = finalRe.test(p.name) && p.out === d;
    const fromX = p.in === d && !final;
    const inN = p.name.endsWith("wo_a") && a.kind === "ds4_attention" ? a.H * a.dv : p.in;   // grouped output proj
    const o = dimExpr(p.out, p.name, "out"), i = dimExpr(p.in, p.name, "in");
    const bw = S("b_w", p.b);
    const ns = p.sub && nsub ? nsub : null;                 // weight repeated per attention sublayer
    const W = M(ns, o, i, bw), X = M(ns, sB, sq, inN === p.in ? i : N(inN), ba), Y = M(ns, sB, sq, o, ba);
    const lbTerms = [{ label: "weights", f: W }];
    if (fromX && !xRead) { lbTerms.push({ label: "input x", f: M(sB, sq, i, ba) }); xRead = true; }
    if (final) lbTerms.push({ label: "block output", f: Y });
    steps.push({
      group: isIdx(p.name) ? "idx" : final || /(^|\.)(wo_a|o_a_proj)$/.test(p.name) ? "out" : "proj", ord: final ? 1 : 0, name: p.name, dt: p.dt,
      einsum: `[B·q, ${p.in}] × [${p.in}, ${p.out}] → [B·q, ${p.out}]`,
      flops: M(N(2), ns, sB, sq, o, i),
      mem: {
        naive: [{ label: "input", f: X }, { label: "weights", f: W }, { label: "output", f: Y }],
        official: [{ label: "input", f: X }, { label: "weights", f: W }, { label: "output", f: Y }],
        bound: lbTerms,
      },
    });
  }
  if (!projs.length) notes.push("No 2-D projection weights found in this block's tensors, so projections are not listed.");
  const minor = kind.mods.filter((m) => !projs.some((p) => p.name === m));
  if (minor.length) notes.push(`Not counted (small or element-wise): ${minor.join(", ")}.`);

  // --- linear attention / SSM
  if (LINEAR.has(a.kind)) {
    const nh = SY("n_h"), lk = SY("d_k"), lv = SY("d_v");
    const state = M(nh, lk, lv);
    const C = 64;
    const nk = a.lin.nk && a.lin.nk !== a.lin.nh ? SY("n_k") : nh;
    const hh = a.lin.nhh > 1 ? SY("n_hh") : null;                                   // DeltaProduct: n_hh keys and values per token
    const qkv = a.kind === "mamba2"
      ? M(sB, sq, A(M(nh, lk), M(N(2), a.lin.ng ? SY("n_g") : nh, lv)), ba)        // x, B, C
      : hh ? M(sB, sq, A(M(nk, lk), M(hh, A(M(nk, lk), M(nh, lv)))), ba)           // q, n_hh × (k, v)
      : M(sB, sq, A(M(N(2), nk, lk), M(nh, lv)), ba);                              // q, k, v
    const o = M(sB, sq, nh, a.kind === "mamba2" ? lk : lv, ba);
    const qkvLabel = a.kind === "mamba2" ? "x, B, C" : "q, k, v";
    const official = [{ label: qkvLabel, f: qkv }, { label: "output", f: o },
      { label: "state in + out", f: M(N(2), sB, state, bs) }];
    if (q > 1) official.push({ label: `chunk states (C = ${C})`, f: M(N(2), sB, CEIL(D(sq, S("C", C))), state, bs) });
    steps.push({
      group: "core", name: "state update + read-out",
      einsum: a.kind === "mamba2" ? "h ← exp(Δ·A)·h + Δ·B ⊗ x ;  y = C·h   (per head)"
        : hh ? "S ← g·S ;  n_hh × { S ← S + β_j (v_j − S k_j) ⊗ k_j } ;  o = S·q   (per head)" : "S ← g·S + k ⊗ v ;  o = S·q   (per head)",
      flops: hh ? M(N(4), sB, sq, hh, state) : M(N(4), sB, sq, state),
      mem: {
        naive: [{ label: qkvLabel, f: qkv }, { label: "output", f: o }, { label: "state read + write per token", f: hh ? M(N(2), sB, sq, hh, state, bs) : M(N(2), sB, sq, state, bs) }],
        official,
        bound: [{ label: Lp ? "state read + write" : "state write", f: M(N(Lp ? 2 : 1), sB, state, bs) }],
      },
    });
    notes.push("FLOPs count the recurrent form (≈ 4 per state element per token), as the compute chart does. Chunked kernels add an intra-chunk term of about 2·C·n_h·(d_k + d_v) per token and run it on tensor cores.");
    notes.push(`Official kernel assumed: ${KERNEL[a.kind]}. The recurrent state is kept in FP32 (b_s = 4).`);
    return finish();
  }

  // --- positions read
  const rs = (a.reads || [{ kind: "full" }]).map((r) => readStats(r, Lp, q));
  const avg = rs.reduce((p, x) => p + x.avg, 0), U = rs.reduce((p, x) => p + x.U, 0), Sx = rs.reduce((p, x) => p + x.Sx, 0);
  const Lbar = S("L̄", avg), sU = S("U", U), sS = S("S", Sx);
  const lines = rs.map((x) => ({ text: readText(x.r), avg: x.avg, def: x.def }));
  for (const r of a.reads || []) {
    if (r.w) sym("w", r.w, "sliding-window size");
    if (r.k) sym("k", r.k, "positions selected per query");
    if (r.r > 1) sym("c", r.r, "compression ratio");
  }
  symbols.push(["L̄", avg, "positions each query reads, on average"], ["U", U, "distinct cached positions read"],
    ["S", Sx, "positions an eager implementation touches (masked ones included)"]);

  // --- indexer (DSA and relatives): score every candidate, keep the top k
  if (a.idx) {
    const ir = { kind: a.idx.r > 1 ? "ratio" : "full", r: a.idx.r };
    const st = readStats(ir, Lp, q);
    const HI = SY("H_I"), dI = SY("d_I"), LI = S("L̄_I", st.avg), UI = S("U_I", st.U);
    symbols.push(["L̄_I", st.avg, "candidates each query scores, on average"], ["U_I", st.U, "distinct index keys read"]);
    const qI = M(sB, sq, HI, dI, ba), cacheI = M(sB, UI, dI, bkv), logits = M(sB, sq, UI, bl);
    steps.push({
      group: "idx", name: "index scores (ReLU, weighted sum over heads)", einsum: "b q h d, b n d → b q n",
      flops: M(N(2), sB, HI, sq, LI, A(dI, N(1))),
      mem: {
        naive: [{ label: "index queries", f: qI }, { label: "index keys", f: cacheI },
          { label: "per-head scores write + read", f: M(N(2), sB, sq, HI, UI, bl) }, { label: "summed scores write", f: logits }],
        official: [{ label: "index queries", f: qI }, { label: "index keys", f: cacheI }, { label: "logits write", f: logits }],
        bound: [{ label: "index keys", f: cacheI }],
      },
    });
    steps.push({
      group: "idx", name: "top-k selection", einsum: "b q n → b q k", flops: null,
      mem: {
        naive: [{ label: "scores read", f: logits }, { label: "indices write", f: M(sB, sq, SY("k"), N(4)) }],
        official: [{ label: "logits read", f: logits }, { label: "indices write", f: M(sB, sq, SY("k"), N(4)) }],
        bound: [],
      },
    });
    notes.push("Index keys are counted at b_kv bytes; DeepSeek stores them in FP8 with a per-token scale.");
  }

  // --- MLA: up-projection, in the form the official kernels use
  const kvb = projs.find((p) => isKvb(p.name));
  let qk, vd, kvPos, kvNaivePos;
  if (a.kind === "mla") {
    const r = SY("r_kv"), dr = mla.dr ? SY("d_r") : null, dn = SY("d_n"), mdv = SY("d_v");
    const bw = S("b_w", kvb?.b || 2);
    kvPos = A(r, dr);                                                  // latent + shared RoPE key
    kvNaivePos = M(H, A(dn, dr, mdv));                                 // eager caches expanded K and V
    if (absorbed) {
      qk = A(r, dr); vd = r;
      steps.push({ group: "proj", name: "absorb W_UK into the query (q_nope · W_UK)", einsum: "b q h n, h n r → b q h r",
        flops: M(N(2), sB, sq, H, dn, r),
        mem: { naive: null, official: [{ label: "q_nope", f: M(sB, sq, H, dn, ba) }, { label: "W_UK", f: M(H, dn, r, bw) }, { label: "q in latent space", f: M(sB, sq, H, r, ba) }],
          bound: [{ label: "W_UK", f: M(H, dn, r, bw) }] } });
      steps.push({ group: "out", ord: -1, name: "value up-projection (o_latent · W_UV)", einsum: "b q h r, h r v → b q h v",
        flops: M(N(2), sB, sq, H, r, mdv),
        mem: { naive: null, official: [{ label: "latent output", f: M(sB, sq, H, r, ba) }, { label: "W_UV", f: M(H, r, mdv, bw) }, { label: "output", f: M(sB, sq, H, mdv, ba) }],
          bound: [{ label: "W_UV", f: M(H, r, mdv, bw) }] } });
    } else {
      qk = A(dn, dr); vd = mdv;
      steps.push({ group: "proj", name: "kv_b_proj over the cached latents (expand K, V for every position read)", einsum: "b L r, r h(n+v) → b L h(n+v)",
        flops: M(N(2), sB, sU, r, H, A(dn, mdv)),
        mem: { naive: null, official: [{ label: "latent cache", f: M(sB, sU, r, bkv) }, { label: "W_UK, W_UV", f: M(r, H, A(dn, mdv), bw) }, { label: "expanded K, V", f: M(sB, sU, H, A(dn, mdv), ba) }],
          bound: [{ label: "W_UK, W_UV", f: M(r, H, A(dn, mdv), bw) }] } });
    }
    // eager (Hugging Face): expands only the new tokens and caches the expanded heads
    const naiveUp = { label: "kv_b_proj on new tokens (input, weights, output)",
      f: A(M(sB, sq, r, ba), M(r, H, A(dn, mdv), bw), M(sB, sq, H, A(dn, mdv), ba)) };
    for (const s of steps) if (s.mem.naive === null) s.mem.naive = [];
    steps.find((s) => s.group === "proj" && s.mem.naive.length === 0 && /absorb|kv_b/.test(s.name)).mem.naive = [naiveUp];
    notes.push(absorbed
      ? "MLA runs in absorbed (MQA) form: W_UK is folded into the query and W_UV applied after attention, so all heads read the same latent cache. FlashMLA does this for decoding, and DeepSeek's sparse-attention kernels for prefill too."
      : "MLA runs in expanded form: kv_b_proj rebuilds per-head K and V for every position read, then a standard attention kernel runs. This is cheaper than the absorbed form when many queries share the context (prefill).");
    notes.push("The eager column follows Hugging Face's implementation, which caches the expanded per-head K and V, so it loses MLA's cache saving.");
  } else {
    qk = dk; vd = dv;
    kvPos = a.shared_kv ? M(Hkv, dk) : M(Hkv, A(dk, dv));
    kvNaivePos = kvPos;
  }

  // --- core attention
  const Hn = a.kind === "mla" ? S("H", a.H) : H;
  const Kexp = (dim) => (a.kind === "mla" ? [] : (a.Hkv || a.H) < a.H ? [{ label: "repeat_kv copy (write + read)", f: M(N(2), sB, Hn, sS, dim, ba) }] : []);
  const kNaive = a.kind === "mla" ? M(sB, sS, Hn, A(SY("d_n"), mla.dr ? SY("d_r") : null), bkv) : M(sB, sS, Hkv, dk, bkv);
  const vNaive = a.kind === "mla" ? M(sB, sS, Hn, SY("d_v"), bkv) : M(sB, sS, Hkv, dv, bkv);
  const qkN = a.kind === "mla" ? A(SY("d_n"), mla.dr ? SY("d_r") : null) : dk;
  const vN = a.kind === "mla" ? SY("d_v") : dv;
  const scores = M(sB, Hn, sq, sS, ba);
  const qRead = M(sB, sq, Hn, qk, ba), oWrite = M(sB, sq, Hn, vd, ba);
  const cacheRead = a.kind === "mla" && !absorbed ? M(sB, sU, Hn, A(SY("d_n"), mla.dr ? SY("d_r") : null, SY("d_v")), ba) : M(sB, sU, kvPos, bkv);
  steps.push({
    group: "core", name: "scores  Q·Kᵀ", einsum: "b h q d, b g L d → b h q L",
    flops: M(N(2), sB, Hn, sq, Lbar, qk, nsub),
    mem: {
      naive: [{ label: "Q", f: M(sB, sq, Hn, qkN, ba) }, { label: "K from cache", f: kNaive }, ...Kexp(qkN), { label: "scores write", f: scores }],
      official: [{ label: "Q", f: qRead }, { label: a.kind === "mla" && !absorbed ? "expanded K, V" : "KV cache", f: cacheRead }, { label: "output", f: oWrite }],
      bound: [{ label: "KV cache", f: M(sB, sU, kvPos, bkv) }],
    },
    fusedNote: "one fused kernel: scores, softmax and P·V stay on chip",
  });
  steps.push({
    group: "core", name: "softmax (max, exp, sum, divide)", einsum: "b h q L → b h q L",
    flops: M(N(5), sB, Hn, sq, Lbar, nsub), mac: false,
    mem: { naive: [{ label: "scores read + probabilities write", f: M(N(2), scores) }], official: [], bound: [] },
  });
  steps.push({
    group: "core", name: "weighted values  P·V", einsum: "b h q L, b g L v → b h q v",
    flops: M(N(2), sB, Hn, sq, Lbar, vd, nsub),
    mem: {
      naive: [{ label: "probabilities", f: scores }, { label: "V from cache", f: vNaive }, ...Kexp(vN), { label: "output", f: M(sB, sq, Hn, vN, ba) }],
      official: [], bound: [],
    },
  });
  const newKv = (pos) => M(sB, sq, pos, bkv);
  const cacheW = [{ label: "new K, V", f: newKv(kvPos) }];
  const cacheWN = [{ label: "new K, V", f: newKv(kvNaivePos) }];
  if (a.idx && a.idx.own_k !== false) { cacheW.push({ label: "new index keys", f: M(sB, sq, SY("d_I"), bkv) }); cacheWN.push(cacheW[1]); }
  steps.push({ group: "cache", name: "cache update", einsum: "append q positions", flops: null,
    mem: { naive: cacheWN, official: cacheW, bound: cacheW } });
  if (nsub) notes.push(`This layer runs ${sub} attention sublayers with their own weights; rows that repeat per sublayer carry the factor n_sub.`);
  if (a.reads?.some((r) => r.kind !== "full")) notes.push("The eager column reads every cached position and masks the ones a query may not see, as reference implementations do; the official kernels read only the selected positions.");
  notes.push(`Official kernel assumed: ${a.kind === "mla" ? KERNEL[absorbed ? "mla_absorbed" : "mla_expanded"] : KERNEL[a.kind]}. Its tiles may re-read K and V from L2 cache; only memory traffic is counted (SOLAR counts traffic the same way).`);
  return finish({ lines, Lbar: avg });

  function finish(extra = {}) {
    const total = { flops: 0, tc: 0, naive: 0, official: 0, bound: 0 };
    for (const s of steps) {
      s.f = s.flops ? ev(s.flops) : 0;
      s.fc = s.mac === false ? 0 : s.f;                   // contraction FLOPs (SOLAR's compute term)
      total.tc += s.fc;
      for (const k of ["naive", "official", "bound"]) s[k] = (s.mem[k] || []).reduce((p, x) => p + ev(x.f), 0);
      total.flops += s.f; total.naive += s.naive; total.official += s.official; total.bound += s.bound;
    }
    return { steps, total, notes, symbols, kind: a.kind, absorbed, ...extra };
  }
}

// Symbolic names for a projection's dimensions: hints by module name first, then any expression over
// this kind's symbols with the same value, else the number itself.
function dimMatcher(a, symbols, SY) {
  const has = (s) => symbols.some(([x]) => x === s);
  const P = (...xs) => M(...xs.map((x) => (typeof x === "string" ? SY(x) : N(x))));
  const cands = [];
  const add = (f) => { if (f.xs ? f.xs.every((x) => x.t !== "s" || has(x.s)) : f.t !== "s" || has(f.s)) cands.push(f); };
  ["d", "H", "H_kv", "d_k", "d_v", "r_q", "r_kv", "H_I", "d_I", "n_h"].filter(has).forEach((s) => add(SY(s)));
  for (const [x, y] of [["H", "d_k"], ["H_kv", "d_k"], ["H_kv", "d_v"], ["H", "d_v"], ["H_I", "d_I"], ["n_h", "d_k"], ["n_h", "d_v"], ["H", "d_n"]]) if (has(x) && has(y)) add(P(x, y));
  if (has("r_kv") && has("d_r")) add(A(SY("r_kv"), SY("d_r")));
  if (has("d_n")) { add(M(SY("H"), A(SY("d_n"), SY("d_r")))); add(M(SY("H"), A(SY("d_n"), SY("d_v")))); }
  if (has("H") && has("d_k")) add(P(2, "H", "d_k"));
  if (has("H_kv") && has("d_k") && has("d_v")) add(M(SY("H_kv"), A(SY("d_k"), SY("d_v"))));
  if (has("H") && has("H_kv") && has("d_k")) add(M(A(SY("H"), M(N(2), SY("H_kv"))), SY("d_k")));
  if (has("n_h") && has("d_k") && has("d_v")) add(M(SY("n_h"), A(M(N(2), SY("d_k")), SY("d_v"))));
  const hints = [
    [/(^|\.)(q_proj|wq)$/, "out", ["H", "d_k"]], [/(^|\.)k_proj$/, "out", ["H_kv", "d_k"]], [/(^|\.)v_proj$/, "out", ["H_kv", "d_v"]],
    [/(^|\.)(o_proj|out_proj|wo)$/, "in", ["H", "d_v"]], [/q_a_proj$|wq_a$/, "out", ["r_q"]], [/indexer\.wq_b$/, "out", ["H_I", "d_I"]],
    [/indexer\.wk$/, "out", ["d_I"]], [/weights_proj$/, "out", ["H_I"]],
    // Gated DeltaProduct (native names): n_hh keys, values and write strengths per token
    [/(^|\.)wq$/, "out", ["n_h", "d_k"]], [/(^|\.)wk$/, "out", ["n_hh", "n_h", "d_k"]], [/(^|\.)wv$/, "out", ["n_hh", "n_h", "d_v"]],
    [/w_beta$/, "out", ["n_hh", "n_h"]], [/w_decay$/, "out", ["n_h"]], [/wo_gate$/, "out", ["n_h", "d_v"]], [/(^|\.)wo$/, "in", ["n_h", "d_v"]],
  ];
  return (v, name, side) => {
    for (const [re, sd, syms] of hints) {
      if (sd === side && re.test(name) && syms.every(has)) {
        const f = syms.length === 1 ? SY(syms[0]) : P(...syms);
        if (ev(f) === v) return f;
      }
    }
    return cands.find((f) => ev(f) === v) || N(v);
  }
}

// ------------------------------------------------------------------ block diagram
// One diagram element per model + layer kind, reused across re-renders so its layout, zoom and pan survive
// changes of phase or batch. Rows of the step table highlight their box; clicking a box opens its row.
const DIAG = new Map();
function attachDiagram(slot, { model, blocks, elk, kind, res, el }) {
  const key = `${model.id}|${kind.sid}|${getLang()}`;
  let d = DIAG.get(key);
  if (!d) {
    const box = document.createElement("div");
    box.className = "attn-diag";
    box.innerHTML = `<svg role="img" aria-label="${esc(t("attn.diagram"))}"></svg><div class="tooltip" hidden></div>
      <div class="attn-diag-tools"><button type="button" data-fit title="${esc(t("attn.diag_fit"))}">⤢</button></div>`;
    d = { box, ready: null, map: [] };
    d.r = new Renderer(box.querySelector("svg"), box.querySelector(".tooltip"), {
      wheelPan: false, onToggle: () => {}, onSelect: (id) => d.onSelect?.(id) });
    // Size the panel to the drawing. Readable mode (default): a very wide block keeps text at scale ≥ 0.65 and pans
    // sideways. Whole mode (the ⤢ button toggles it): scale down until the whole drawing fits the panel's width.
    d.whole = false;
    d.fit = () => {
      if (!d.r.bounds?.w) return;
      const w = d.box.clientWidth - 40, k0 = Math.min(1.1, w / d.r.bounds.w), k = d.whole ? k0 : Math.max(0.65, k0);
      d.box.style.height = `${Math.round(Math.max(200, Math.min(d.whole ? 640 : 480, d.r.bounds.h * k + 50)))}px`;
      if (k === k0) d.r.fit();
      else { d.r.view = { k, x: 20, y: 25 }; d.r._apply(); }
      const btn = d.box.querySelector("[data-fit]");
      if (btn) {                                        // the button says what a click will do
        const cuts = Math.min(1.1, w / d.r.bounds.w) < 0.65;
        btn.title = t(!cuts ? "attn.diag_fit" : d.whole ? "attn.diag_readable" : "attn.diag_whole");
        btn.setAttribute("aria-pressed", String(d.whole));
      }
    };
    box.querySelector("[data-fit]").addEventListener("click", () => {      // toggles only when the drawing is cut off;
      const cuts = d.r.bounds?.w && (d.box.clientWidth - 40) / d.r.bounds.w < 0.65;   // otherwise it just resets the view
      d.whole = cuts ? !d.whole : false; d.fit();
    });
    // the panel spans the window: fit again when its width changes (window resize, phone rotation)
    let lastW = 0;
    new ResizeObserver(() => {
      const w = box.clientWidth;
      if (d.fitted && w && Math.abs(w - lastW) > 4) { lastW = w; requestAnimationFrame(() => d.fit()); }
      else if (!lastW) lastW = w;
    }).observe(box);
    const built = buildGraph({ model, blocks, level: 1, expanded: new Set(), collapsed: new Set(), only: { sid: kind.sid } });
    d.built = built;
    d.ready = elk.layout(built.elk).then((laid) => { d.r.draw(laid, built.meta, built.edges, null); d.drawn = true; })
      .catch((e) => { box.innerHTML = `<p class="note">${esc(e.message)}</p>`; });
    DIAG.set(key, d);
  }
  slot.replaceWith(d.box);
  d.ready.then(() => {
    if (!d.fitted && d.box.isConnected && d.r.bounds?.w) { d.fit(); d.fitted = true; }
    d.map = stepNodes(res, d.built.meta);
    const mark = (id, on) => id && d.box.querySelector(`[data-id="${CSS.escape(id)}"]`)?.classList.toggle("hl", on);
    el.querySelectorAll("tr.step").forEach((row) => {
      const id = d.map[+row.dataset.step];
      row.addEventListener("mouseenter", () => mark(id, true));
      row.addEventListener("mouseleave", () => mark(id, false));
      row.addEventListener("focus", () => mark(id, true));
      row.addEventListener("blur", () => mark(id, false));
      row.addEventListener("pointerdown", (ev) => { if (ev.pointerType === "touch") { d.box.querySelectorAll(".hl").forEach((n) => n.classList.remove("hl")); mark(id, true); } });
    });
    d.onSelect = (id) => {
      const i = d.map.indexOf(id);
      if (i < 0) return;
      const row = el.querySelector(`tr.step[data-step="${i}"]`), det = el.querySelector(`[data-detail="${i}"]`);
      if (!row) return;
      if (det.hidden) row.click();
      row.scrollIntoView({ behavior: "smooth", block: "center" });
      row.classList.remove("flash"); void row.offsetWidth; row.classList.add("flash");
    };
  });
}

// A standalone diagram of one attention layer kind, for report slides: its own renderer each time, fitted to the
// slot's size (the slot must have a height). Drag to pan, ctrl/⌘ + scroll to zoom; refits when the slot resizes.
export async function attnFigure(slot, { model, blocks, elk, kindId }) {
  const kinds = attnKinds(model);
  const kind = kinds.find((k) => k.id === String(kindId ?? "")) || kinds[0];
  if (!kind) { slot.innerHTML = `<p class="note">${t("attn.none")}</p>`; return; }
  slot.classList.add("attn-diag");
  slot.innerHTML = `<svg role="img" aria-label="${esc(t("attn.diagram"))} — ${esc(kind.label)}"></svg><div class="tooltip" hidden></div>`;
  const r = new Renderer(slot.querySelector("svg"), slot.querySelector(".tooltip"), { wheelPan: false, onToggle: () => {}, onSelect: () => {} });
  const built = buildGraph({ model, blocks, level: 1, expanded: new Set(), collapsed: new Set(), only: { sid: kind.sid } });
  r.draw(await elk.layout(built.elk), built.meta, built.edges, null);
  r.fit();
  let w = slot.clientWidth;
  new ResizeObserver(() => { if (Math.abs(slot.clientWidth - w) > 4 && slot.clientWidth) { w = slot.clientWidth; r.fit(); } }).observe(slot);
  return kind;
}

// Which diagram box each step belongs to: projections by module name, the rest by the template's op ids.
function stepNodes(res, meta) {
  const nodes = [...meta.values()].filter((m) => m.kind === "weight" || m.kind === "op");
  const byMod = (name) => nodes.find((m) => (m.modules || []).includes(name))?.id || null;
  const local = (x) => (meta.has(`A/${x}`) ? `A/${x}` : null);
  const attached = (x) => nodes.find((m) => /^A\/\+[^/]+\//.test(m.id) && m.id.endsWith("/" + x))?.id || null;
  const core = ["attn", "state", "ssm", "lin"].map(local).find(Boolean) || null;
  return res.steps.map((s) => {
    if (s.dt) return byMod(s.name);
    if (/W_UK|W_UV|kv_b/.test(s.name)) return local("kv_b");
    if (s.group === "core") return core;
    if (s.group === "cache") return local("cache") || core;
    if (s.group === "idx") return (/top-k/.test(s.name) && attached("topk")) || attached("score");
    return null;
  });
}

// ------------------------------------------------------------------ view
const PH = { prefill: { q: 8192, Lp: 0 }, decode: { q: 1, Lp: 32768 }, chunked: { q: 2048, Lp: 32768 }, spec: { q: 4, Lp: 32768 } };
const GROUPS = ["proj", "idx", "core", "cache", "out"];
const fmtB = (v) => (v ? fmtBytes(v) : "0");
const ai = (f, b) => (b ? (f / b >= 100 ? (f / b).toFixed(0) : (f / b).toFixed(1)) : "–");

export function renderAttn(el, { model, entry, onBack, st, blocks, elk }) {
  const kinds = attnKinds(model);
  st.kind = kinds.find((k) => k.id === st.kind) ? st.kind : kinds[0]?.id;
  if (st.explainOpen === undefined) { try { st.explainOpen = localStorage.getItem("mv-attn-explain") === "1"; } catch { st.explainOpen = false; } }
  st.phase ||= "decode"; st.B ||= 1; st.kvBytes ||= 2; st.mlaForm ||= "auto";
  st.p ||= JSON.parse(JSON.stringify(PH));
  const head = `<div class="view-head attn-head"><h2>${t("attn.title")} — ${esc(entry.label)}</h2>
    <div class="attn-intro"><a href="#" data-back>← ${t("attn.back")}</a> · ${t("attn.intro")}</div></div>`;
  if (!kinds.length) { el.innerHTML = head + `<p class="note attn-pad">${t("attn.none")}</p>`; wire(); return; }
  const kind = kinds.find((k) => k.id === st.kind);
  const p = st.p[st.phase];
  const res = analyse(model, kind, { B: st.B, q: p.q, Lp: p.Lp, kvBytes: st.kvBytes, mlaForm: st.mlaForm, phase: st.phase });
  const all = kinds.map((k) => ({ k, r: k === kind ? res : analyse(model, k, { B: st.B, q: p.q, Lp: p.Lp, kvBytes: st.kvBytes, mlaForm: st.mlaForm }) }));

  let h = head + `<div class="attn">`;
  // layer kinds
  h += `<div class="attn-kinds">${kinds.map((k) => `<button type="button" data-kind="${k.id}" aria-pressed="${k.id === st.kind}">${esc(k.label)} <span class="sub">×${k.n}</span></button>`).join("")}</div>`;
  // controls
  const more = st.phase === "chunked" || st.phase === "spec" || st.more;
  const phases = ["prefill", "decode", ...(more ? ["chunked", "spec"] : [])];
  h += `<div class="attn-ctl"><div class="seg" role="radiogroup">${phases.map((ph) => `<button type="button" data-phase="${ph}" role="radio" aria-checked="${ph === st.phase}">${t("attn.ph_" + ph)}</button>`).join("")}</div>`;
  if (!more) h += `<button type="button" class="linkish" data-more>${t("attn.more")}</button>`;
  const inp = (key, label, v) => `<label class="field">${label}<input type="number" min="${key === "Lp" ? 0 : 1}" step="1" value="${v}" data-in="${key}"></label>`;
  h += inp("B", t("attn.batch"), st.B);
  if (st.phase === "prefill") h += inp("q", t("attn.prompt"), p.q);
  if (st.phase === "decode") h += inp("Lp", t("attn.context"), p.Lp);
  if (st.phase === "chunked") h += inp("Lp", t("attn.prefix"), p.Lp) + inp("q", t("attn.chunk"), p.q);
  if (st.phase === "spec") h += inp("Lp", t("attn.context"), p.Lp) + inp("draft", t("attn.drafts"), p.q - 1);
  h += `<label class="field">${t("attn.kv_dtype")}<select data-kvb><option value="2"${st.kvBytes === 2 ? " selected" : ""}>BF16</option><option value="1"${st.kvBytes === 1 ? " selected" : ""}>FP8</option></select></label>`;
  if (kind.attn.kind === "mla") h += `<label class="field">${t("attn.mla_form")}<select data-mla>${["auto", "expanded", "absorbed"].map((f) => `<option value="${f}"${st.mlaForm === f ? " selected" : ""}>${t("attn.mla_" + f)}</option>`).join("")}</select></label>`;
  h += `</div>`;
  h += `<p class="note">${t("attn.phase_line", { B: st.B, q: p.q.toLocaleString("en-US"), Lp: p.Lp.toLocaleString("en-US"), Le: (p.Lp + p.q).toLocaleString("en-US") })}</p>`;

  // the block's diagram (kept between re-renders; see diagram())
  h += `<details class="attn-diag-wrap"${st.diagOpen === false ? "" : " open"}><summary>${t("attn.diagram")}</summary>
    <div data-diag-slot></div><p class="note">${t("attn.diag_hint")}</p></details>`;

  // summary
  const T = res.total;
  h += `<div class="tbl-wrap"><table class="attn-sum"><thead><tr><th></th><th>${t("attn.flops")}</th>${colHeads()}</tr></thead><tbody>`;
  h += `<tr><th>${t("attn.per_layer")}</th><td>${fmtFlops(T.flops)}</td><td>${fmtB(T.naive)}</td><td>${fmtB(T.official)}</td><td>${fmtB(T.bound)}</td></tr>`;
  h += `<tr class="sub"><th>${t("attn.intensity")}</th><td></td><td>${ai(T.flops, T.naive)}</td><td>${ai(T.flops, T.official)}</td><td>${ai(T.flops, T.bound)}</td></tr>`;
  h += `<tr><th>${t("attn.this_kind", { n: kind.n })}</th><td>${fmtFlops(T.flops * kind.n)}</td><td>${fmtB(T.naive * kind.n)}</td><td>${fmtB(T.official * kind.n)}</td><td>${fmtB(T.bound * kind.n)}</td></tr>`;
  if (kinds.length > 1) {
    const s = (k) => all.reduce((p2, { k: kk, r }) => p2 + r.total[k] * kk.n, 0);
    h += `<tr><th>${t("attn.all_kinds", { n: kinds.reduce((p2, k) => p2 + k.n, 0) })}</th><td>${fmtFlops(s("flops"))}</td><td>${fmtB(s("naive"))}</td><td>${fmtB(s("official"))}</td><td>${fmtB(s("bound"))}</td></tr>`;
  }
  h += `</tbody></table></div>`;
  if (res.lines) {
    h += `<p class="note">${t("attn.reads")} ${res.lines.map((l) => esc(l.text)).join(" + ")}: ${math(mi("L̄"))} = ${num(res.Lbar)} ${t("attn.per_query")}`;
    const defs = res.lines.filter((l) => l.def);
    if (defs.length === res.lines.length && defs.length === 1) h += ` (${math(mi("L̄") + "<mo>=</mo>" + ml(defs[0].def, false))})`;
    h += `.</p>`;
  }

  h += explainHtml(res, st);

  // steps
  h += `<div class="tbl-wrap"><table class="attn-steps"><thead><tr><th>${t("attn.step")}</th><th>${t("attn.flops")}</th>${colHeads()}</tr></thead>`;
  for (const g of GROUPS) {
    const ss = res.steps.filter((s) => s.group === g).sort((x, y) => (x.ord || 0) - (y.ord || 0));
    if (!ss.length) continue;
    h += `<tbody><tr class="grp"><th colspan="5">${t("attn.g_" + g)}</th></tr>`;
    ss.forEach((s) => {
      const i = res.steps.indexOf(s);
      const off = s.mem.official && !s.mem.official.length && s.group === "core" ? `<span class="sub">${t("attn.on_chip")}</span>` : fmtB(s.official);
      h += `<tr class="step" data-step="${i}" tabindex="0"><td><span class="tw">▸</span> ${esc(s.name)}${s.dt ? ` <span class="sub">${esc(s.dt)}</span>` : ""}</td>
        <td>${s.flops ? fmtFlops(s.f) : "–"}</td><td>${fmtB(s.naive)}</td><td>${off}</td><td>${fmtB(s.bound)}</td></tr>`;
      h += `<tr class="detail" data-detail="${i}" hidden><td colspan="5">${detailHtml(s)}</td></tr>`;
    });
    h += `</tbody>`;
  }
  h += `</table></div>`;

  h += roofHtml(st, res);

  // symbols and notes
  h += `<h3>${t("attn.symbols")}</h3><dl class="attn-syms">${res.symbols.map(([s, v, w]) => `<dt>${math(mi(s))}</dt><dd>${num(v)} <span class="sub">${esc(w)}</span></dd>`).join("")}</dl>`;
  h += `<h3>${t("attn.notes")}</h3><ul class="attn-notes">${res.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>`;
  h += `</div>`;
  el.innerHTML = h;
  wire();

  function wire() {
    const rerender = () => renderAttn(el, { model, entry, onBack, st, blocks, elk });
    el.querySelector(".attn-diag-wrap")?.addEventListener("toggle", (e) => { st.diagOpen = e.target.open; if (e.target.open) diagram(); });
    const diagram = () => {
      const slot = el.querySelector("[data-diag-slot]");
      if (slot && kinds.length && blocks && elk) attachDiagram(slot, { model, blocks, elk, kind: kinds.find((k) => k.id === st.kind), res, el, st });
    };
    diagram();
    if (kinds.length) {
      const kind = kinds.find((k) => k.id === st.kind);
      wireRoof(el, { res, st, rerender, maxCtx: model.compute?.context || model.config?.context,
        analyse: (q, Lp, B) => analyse(model, kind, { B, q, Lp, kvBytes: st.kvBytes, mlaForm: st.mlaForm }) });
    }
    el.querySelector("[data-back]")?.addEventListener("click", (e) => { e.preventDefault(); onBack(); });
    el.querySelectorAll("[data-kind]").forEach((b) => b.addEventListener("click", () => { st.kind = b.dataset.kind; rerender(); st.onChange?.(); }));
    el.querySelectorAll("[data-phase]").forEach((b) => b.addEventListener("click", () => { st.phase = b.dataset.phase; rerender(); }));
    el.querySelector("[data-more]")?.addEventListener("click", () => { st.more = true; rerender(); });
    el.querySelectorAll("[data-in]").forEach((i) => i.addEventListener("change", () => {
      const v = Math.max(+i.min, Math.round(+i.value || 0));
      const ph = st.p[st.phase];
      if (i.dataset.in === "B") st.B = Math.max(1, v);
      else if (i.dataset.in === "draft") ph.q = v + 1;
      else ph[i.dataset.in] = i.dataset.in === "q" ? Math.max(1, v) : v;
      rerender();
    }));
    el.querySelector("#attn-explain")?.addEventListener("toggle", (e) => {
      st.explainOpen = e.target.open;
      try { localStorage.setItem("mv-attn-explain", e.target.open ? "1" : "0"); } catch { /* ignore */ }
    });
    el.querySelectorAll("[data-explain-link]").forEach((a) => a.addEventListener("click", (e) => {
      e.preventDefault();
      const d = el.querySelector("#attn-explain");
      if (!d) return;
      d.open = true;
      d.scrollIntoView({ behavior: "smooth", block: "start" });
    }));
    el.querySelector("[data-kvb]")?.addEventListener("change", (e) => { st.kvBytes = +e.target.value; rerender(); });
    el.querySelector("[data-mla]")?.addEventListener("change", (e) => { st.mlaForm = e.target.value; rerender(); });
    el.querySelectorAll("tr.step").forEach((r) => {
      const toggle = () => {
        const d = el.querySelector(`[data-detail="${r.dataset.step}"]`);
        d.hidden = !d.hidden;
        r.querySelector(".tw").textContent = d.hidden ? "▸" : "▾";
      };
      r.addEventListener("click", toggle);
      r.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
    });
  }
}

const colHeads = () => ["naive", "official", "bound"].map((k) => `<th title="${esc(t("attn.tip_" + k))}">${t("attn." + k)}</th>`).join("");

// "What the three memory columns mean": fixed text plus one line computed for the current settings.
function explainHtml(res, st) {
  let live = "";
  const core = res.steps.filter((s) => s.group === "core");
  const sum = (re) => core.reduce((p, s) => p + (s.mem.naive || []).filter((x) => re.test(x.label)).reduce((q, x) => q + ev(x.f), 0), 0);
  if (res.kind && LINEAR.has(res.kind)) {
    const st8 = sum(/state/);
    if (st8) live = t("attn.ex_live_lin", { s: fmtB(st8), e: fmtB(res.total.naive), o: fmtB(res.total.official) });
  } else {
    const sc = sum(/scores|probabilities/), rk = sum(/repeat_kv/), kv = sum(/from cache/);
    const coreOff = core.reduce((p, s) => p + s.official, 0);
    live = t("attn.ex_live", { s: fmtB(sc), k: fmtB(kv), e: fmtB(res.total.naive), o: fmtB(res.total.official), c: fmtB(coreOff) })
      + (rk ? " " + t("attn.ex_live_rk", { r: fmtB(rk) }) : "");
  }
  return `<details class="attn-explain" id="attn-explain"${st.explainOpen ? " open" : ""}><summary>${t("attn.ex_title")}</summary>
    <div class="attn-ex-body">${t("attn.ex_body")}${live ? `<p class="attn-ex-live">${live}</p>` : ""}</div></details>`;
}

// One step: einsum, FLOPs equation (symbols, numbers, result), memory terms for each column.
function detailHtml(s) {
  let h = `<div class="attn-detail"><div class="ein"><span class="sub">${t("attn.einsum")}</span> <code>${esc(s.einsum)}</code></div>`;
  if (s.flops) {
    h += `<div class="eq"><span class="sub">FLOPs</span><div>${eqHtml(s.flops)}</div><div>${math("<mo>=</mo>" + ml(s.flops, true))}</div><div><b>= ${fmtFlops(s.f)}</b></div></div>`;
  }
  h += `<div class="mem">`;
  for (const k of ["naive", "official", "bound"]) {
    const terms = s.mem[k] || [];
    h += `<div class="col"><div class="sub">${t("attn." + k)}</div>`;
    if (!terms.length) h += `<div class="sub">${k === "official" && s.group === "core" ? t("attn.on_chip_long") : t("attn.nothing")}</div>`;
    else {
      h += `<table>${terms.map((x) => `<tr><td>${esc(x.label)}</td><td>${eqHtml(x.f)}</td><td>${subHtml(x.f)}</td><td>${fmtB(ev(x.f))}</td></tr>`).join("")}`;
      if (terms.length > 1) h += `<tr class="tot"><td>${t("attn.total")}</td><td></td><td></td><td>${fmtB(s[k])}</td></tr>`;
      h += `</table>`;
    }
    h += `</div>`;
  }
  h += `</div>`;
  if (s.fusedNote) h += `<div class="sub">${t("attn.fused_note")}</div>`;
  return h + `</div>`;
}
