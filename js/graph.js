// Build an ELK graph for one model at the current level of detail (design.md §7).
//
// Levels: 1 model (layer groups collapsed), 2 layer (one representative layer per group),
// 3 block (inside each block), 4 tensor (same graph as 3; the panel shows tensors).
// Any node can be opened or closed by hand; that overrides the level for that node.

import { fmtParams, brief, measure, FONTS, layersLabel, derive } from "./format.js?v=7b4a54531e";
import { t, has } from "./i18n.js?v=7b4a54531e";

// Short one-line description per block type: i18n key brief.<block> (YAML `brief` wins when present).

const SIDE_PARTS = (part) => t("part." + part);

// ---------------------------------------------------------------- layer groups
// Second pass: fold a sequence of items that repeats with the same shape but different counts, e.g.
// [(E M)×4, Attention], [(E M)×5, Attention], ... in Nemotron-H / Nemotron 3.
export function compressGroups(items) {
  const shape = (it) => (it.type === "run" ? `r:${it.sig}` : `R:${it.unit.map((u) => u.sig).join(",")}`);
  const keys = items.map(shape);
  const out = [];
  let i = 0;
  while (i < items.length) {
    let best = null;
    for (let p = 2; p <= 4 && i + 2 * p <= items.length; p++) {
      if (!items.slice(i, i + p).some((it) => it.type === "repeat")) continue;
      let r = 1;
      while (i + (r + 1) * p <= items.length && keys.slice(i, i + p).every((k, j) => k === keys[i + r * p + j])) r++;
      if (r >= 2 && (!best || p * r > best.p * best.r)) best = { p, r };
    }
    if (best) {
      const members = [];
      for (let k = 0; k < best.r; k++) members.push(items.slice(i + k * best.p, i + (k + 1) * best.p));
      const last = members[members.length - 1];
      out.push({ type: "group", members, reps: best.r, layers: [members[0][0].layers[0], last[last.length - 1].layers[1]] });
      i += best.p * best.r;
    } else {
      out.push(items[i]);
      i++;
    }
  }
  return out;
}

export function compressRuns(segments) {
  const runs = segments.map((s) => ({ sig: s.sig, layers: s.layers, n: s.layers[1] - s.layers[0] + 1 }));
  const same = (a, b) => a.sig === b.sig && a.n === b.n;
  const items = [];
  let i = 0;
  while (i < runs.length) {
    let best = null;
    for (let p = 1; p <= 6 && i + 2 * p <= runs.length; p++) {
      let r = 1;
      while (i + (r + 1) * p <= runs.length) {
        let ok = true;
        for (let k = 0; k < p; k++) if (!same(runs[i + k], runs[i + r * p + k])) { ok = false; break; }
        if (!ok) break;
        r++;
      }
      const cover = p * r;
      if (r >= 2 && cover >= 3 && (!best || cover > best.cover)) best = { p, r, cover };
    }
    if (best) {
      items.push({ type: "repeat", unit: runs.slice(i, i + best.p), reps: best.r,
                   layers: [runs[i].layers[0], runs[i + best.cover - 1].layers[1]] });
      i += best.cover;
    } else {
      items.push({ type: "run", ...runs[i] });
      i++;
    }
  }
  return items;
}

// ---------------------------------------------------------------- builder
// only: { sid } builds just the attention block of one layer signature, opened (attention page).
export function buildGraph({ model, blocks, level, expanded, collapsed, only }) {
  const cfg = derive(model.config || {});
  const meta = new Map();          // id -> node info for rendering / panel
  const parent = new Map();        // id -> parent id ("root" for top level)
  const elkNodes = new Map();      // id -> elk node object
  const edges = [];
  const root = { id: "root", children: [], edges: [], layoutOptions: {
    "elk.algorithm": "layered",
    "elk.direction": "DOWN",
    "elk.hierarchyHandling": "INCLUDE_CHILDREN",
    "elk.edgeRouting": "ORTHOGONAL",
    "elk.layered.spacing.nodeNodeBetweenLayers": "24",
    "elk.spacing.nodeNode": "22",
    "elk.spacing.edgeNode": "14",
    "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
    "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
  } };
  elkNodes.set("root", root);

  // manual overrides that actually apply to a node of this graph (for the detail-bar hints)
  const deeper = new Map(), shallower = new Set();
  const isOpen = (id, need) => {
    if (expanded.has(id) && level < need) deeper.set(id, need <= 4 ? need : Math.min(4, level + 1));
    if (collapsed.has(id) && level >= need) shallower.add(id);
    return expanded.has(id) || (!collapsed.has(id) && level >= need);
  };
  const blockDef = (b) => blocks[b] || { id: b, name: b, short: b, category: "unknown" };
  const briefOf = (b) => brief(blockDef(b).brief || (has("brief." + b) ? t("brief." + b) : ""), cfg);

  function add(parentId, m) {
    meta.set(m.id, m);
    parent.set(m.id, parentId);
    const node = { id: m.id };
    if (m.kind === "dot") {
      node.width = 8; node.height = 8;
    } else if (m.open) {
      node.children = [];
      node.layoutOptions = { "elk.padding": "[top=40,left=14,bottom=14,right=14]" };
      const w = Math.max(measure(m.label, FONTS.title), measure(m.sub, FONTS.sub)) + 60;
      // ELK applies a compound node's minimum size transposed in this DOWN layout (checked: "(w,h)"
      // came out as height w, width from the children), so give it as (h,w): the box is then at least
      // as wide as its title, instead of a title-width of empty space below short contents
      node.layoutOptions["elk.nodeSize.minimum"] = `(40,${Math.ceil(w)})`;
      node.layoutOptions["elk.nodeSize.constraints"] = "MINIMUM_SIZE";
    } else {
      const lines = [m.label, m.sub, m.params ? fmtParams(m.params) : ""].filter(Boolean);
      const w = Math.max(
        measure(m.label, FONTS.title) + (m.expandable ? 30 : 0),
        measure(m.sub, FONTS.sub),
        measure(m.paramText || "", FONTS.small),
      );
      node.width = Math.ceil(Math.max(w + 26, m.kind === "op" ? 60 : 96));
      node.height = m.kind === "op" ? (m.sub ? 40 : 28) : 14 + 17 * Math.max(1, lines.length);
    }
    const p = elkNodes.get(parentId);
    p.children.push(node);
    elkNodes.set(m.id, node);
    return m.id;
  }

  function edge(s, t, opts = {}) {
    if (!s || !t) return;
    edges.push({ id: `e${edges.length}`, s, t, label: opts.label, cls: opts.cls || "" });
  }

  function dot(parentId, id) {
    return add(parentId, { id, kind: "dot" });
  }

  // ------------------------------------------------ blocks
  function blockNode(parentId, id, inst, ctx, need) {
    const def = blockDef(inst.block);
    const hasTpl = Array.isArray(def.nodes) && def.nodes.length > 0;
    const attached = (ctx.attached || []);
    const open = hasTpl && isOpen(id, need);
    const per = ctx.count > 1 ? t("g.per_layer", { p: fmtParams(inst.params) }) : fmtParams(inst.params);
    const extra = attached.map((a) => "+ " + blockDef(a.block).short).join(" ");
    const m = {
      id, kind: "block", block: inst.block, inst, part: ctx.part, layers: ctx.layers, count: ctx.count,
      label: (ctx.labelPrefix || "") + (def.short || def.name) + (ctx.note ? ` (${ctx.note})` : "") + (extra ? " " + extra : ""),
      sub: inst.fused ? t("g.fused_into", { m: inst.fused }) : briefOf(inst.block), params: inst.params,
      paramText: inst.params ? per : "",
      category: inst.generic && def.category === "unknown" ? "unknown" : (def.category || "unknown"),
      expandable: hasTpl, open, attached,
    };
    add(parentId, m);
    if (!open) return { in: id, out: id };

    const din = dot(id, `${id}/in`);
    const dout = dot(id, `${id}/out`);
    const present = new Map();
    for (const n of def.nodes) {                       // weights: present if a module matches
      if (n.when || n.unless) continue;
      if (!n.op && n.role) {
        const re = new RegExp(n.role);
        const mods = inst.modules.filter((mod) => re.test(mod));
        if (mods.length) present.set(n.id, mods);
      } else {
        present.set(n.id, []);
      }
    }
    for (const n of def.nodes) {                       // conditional nodes: depend on others
      if (!(n.when || n.unless)) continue;
      if (n.when && !present.has(n.when)) continue;
      if (n.unless && present.has(n.unless)) continue;
      present.set(n.id, []);
    }
    for (const n of def.nodes) {
      if (!present.has(n.id)) continue;
      add(id, {
        id: `${id}/${n.id}`, kind: n.op ? "op" : "weight", label: brief(n.label, cfg) || n.label.replace(/\s*[×x]?\{\w+\}/g, ""),
        sub: brief(n.sub || "", cfg), category: n.op ? "op" : (def.category || "unknown"),
        modules: present.get(n.id), block: inst.block, part: ctx.part, layers: ctx.layers, parentBlock: id, note: n.note,
      });
    }
    const ref = (x) => (x === "in" ? din : x === "out" ? dout : present.has(x) ? `${id}/${x}` : null);
    for (const [a, b, label, cond] of def.edges || []) {
      if (cond?.when && !present.has(cond.when)) continue;
      if (cond?.unless && present.has(cond.unless)) continue;
      const s = ref(a), d = ref(b);
      const lbl = def.edge_labels?.[`${a}>${b}`] ?? label;          // translated labels from the overlay
      if (s && d) edge(s, d, { label: lbl ? brief(lbl, cfg) : undefined });
    }
    // attached add-ons (indexer, compressor, sink) feed the attention op
    const target = present.has("attn") ? `${id}/attn` : dout;
    attached.forEach((a, k) => {
      const r = blockNode(id, `${id}/+${a.block}`, a, { ...ctx, attached: [], labelPrefix: "" }, need + 1);
      edge(din, r.in, { cls: "aux" });
      edge(r.out, target, { cls: "aux", label: a.block === "dsa_indexer" ? t("g.topk_positions")
        : a.block === "csa_compressor" ? t("g.compressed_kv") : undefined });
    });
    return { in: id, out: id };
  }

  // ------------------------------------------------ one attention block (attention page)
  if (only) {
    const sig = model.structure.language.signatures[only.sid];
    const mix = sig.blocks.filter((b) => b.slot === "mixer");
    const main = mix.find((b) => !b.attach) || mix[0];
    const attached = mix.filter((b) => b !== main);
    const nsub = main && /^[a-z_]+\.N\./.test(main.modules[0] || "") ? 2 : 1;
    const half = (b) => (nsub > 1 ? { ...b, params: b.params / nsub } : b);
    const id = "A";
    expanded = new Set([id, ...attached.map((a) => `${id}/+${a.block}`)]);
    collapsed = new Set();
    const li = sig.first_layer ?? 0;
    const src = add("root", { id: "io:in", kind: "io", label: t("attn.d_in"), category: "io" });
    const r = blockNode("root", id, half(main), { part: "language", layers: [li, li], count: 1, attached: attached.map(half) }, 9);
    const dst = add("root", { id: "io:out", kind: "io", label: t("attn.d_out"), category: "io" });
    edge(src, r.in);
    edge(r.out, dst);
    // left to right fits the page's wide panel; ELK reads the compound minimum size untransposed here
    root.layoutOptions["elk.direction"] = "RIGHT";
    for (const n of elkNodes.values()) {
      const mn = n.layoutOptions?.["elk.nodeSize.minimum"];
      if (mn) n.layoutOptions["elk.nodeSize.minimum"] = mn.replace(/\((\d+),(\d+)\)/, "($2,$1)");
    }
    return place();
  }

  // ------------------------------------------------ one layer (signature)
  function layerChildren(parentId, sig, ctx, needBlock) {
    const bySlot = {};
    for (const b of sig.blocks) (bySlot[b.slot || "other"] ||= []).push(b);
    // "pre_any" (Nemotron's single norm): before the mixer, or before the FFN in FFN-only layers
    if (bySlot.pre_any) (bySlot[bySlot.mixer ? "pre_mixer" : "pre_ffn"] ||= []).push(...bySlot.pre_any);
    const one = (slot) => (bySlot[slot] || [])[0];
    const P = parentId;
    const din = dot(P, `${P}/in`);
    const dout = dot(P, `${P}/out`);
    let cur = din;
    const step = (id) => { edge(cur, id); cur = id; };
    const plus = (id) => add(P, { id, kind: "op", label: "+", category: "op" });

    if (one("mtp_in")) {
      const r = blockNode(P, `${P}/mtp_in`, one("mtp_in"), ctx, needBlock);
      step(r.in);
      const tok = add(P, { id: `${P}/nexttok`, kind: "io", label: t("g.next_token_embedding"), category: "embedding" });
      edge(tok, r.in, { cls: "aux" });
    }
    const hc = one("hc");
    const extra = one("extra");
    const addExtra = () => {                      // side branch added to the residual stream
      const r = blockNode(P, `${P}/extra`, extra, ctx, needBlock);
      const pe = plus(`${P}/adde`);
      edge(cur, r.in, { cls: "aux" });
      edge(r.out, pe, { cls: "aux" });
      step(pe);
    };
    // rule option pos: before_hc (Qwen PLE adds to all streams before the hyper-connection mix)
    if (extra && extra.pos === "before_hc") addExtra();
    if (hc) step(blockNode(P, `${P}/hc1`, hc, ctx, needBlock).in);
    if (extra && extra.pos !== "before_hc") addExtra();

    const mix = bySlot.mixer || [];
    const main = mix.find((b) => !b.attach) || mix[0];
    const attached = mix.filter((b) => b !== main);
    const ffns = bySlot.ffn || [];
    const shortcut = one("shortcut");
    // LongCat stores two attention + FFN sublayers per layer under index N (self_attn.N, mlps.N)
    const nsub = main && /^[a-z_]+\.N\./.test(main.modules[0] || "") ? 2 : 1;
    const half = (b) => (nsub > 1 ? { ...b, params: b.params / nsub } : b);
    const lt = sig.layer_type || "";
    const note = /^CSA2/.test(lt) ? lt : /^sliding window only/.test(lt) ? t("g.sliding_only")
      : /sliding|local|swa/i.test(lt) ? t("g.sliding_window") : /RoPE|NoPE|top-k/.test(lt) ? lt : /full|global/i.test(lt) ? t("g.full_attention") : "";
    let scFrom = null, lastAdd = null;

    for (let s = 0; s < nsub; s++) {
      const sx = nsub > 1 ? `@${s}` : "";
      const stream0 = cur;
      if (one("pre_mixer")) step(blockNode(P, `${P}/n1${sx}`, half(one("pre_mixer")), ctx, needBlock).in);
      if (main) {
        step(blockNode(P, `${P}/mixer${sx}`, half(main), { ...ctx, attached: attached.map(half), note,
          labelPrefix: nsub > 1 ? t("g.sublayer", { n: s + 1 }) : "" }, needBlock).in);
        for (const [k, b] of (bySlot.post_mixer || []).entries()) step(blockNode(P, `${P}/pm${k}${sx}`, half(b), ctx, needBlock).in);
        if (ffns.length || one("pre_ffn")) {
          const a1 = plus(`${P}/add1${sx}`);
          edge(stream0, a1, { cls: "res", label: t("g.residual") });
          step(a1);
        }
      }
      if (s === 0 && shortcut) scFrom = cur;
      const stream1 = main && !(ffns.length || one("pre_ffn")) ? stream0 : cur;
      if (hc && main && (ffns.length || one("pre_ffn"))) step(blockNode(P, `${P}/hc2`, hc, ctx, needBlock).in);
      if (one("pre_ffn")) step(blockNode(P, `${P}/n2${sx}`, half(one("pre_ffn")), ctx, needBlock).in);
      if (ffns.length === 1) {
        step(blockNode(P, `${P}/ffn0${sx}`, half(ffns[0]), ctx, needBlock).in);
      } else if (ffns.length > 1) {                       // e.g. Gemma 4: dense FFN and MoE side by side
        const fork = cur;
        const join = add(P, { id: `${P}/ffnsum${sx}`, kind: "op", label: "+", category: "op", sub: t("g.sum_branches") });
        ffns.forEach((f, k) => {
          const r = blockNode(P, `${P}/ffn${k}${sx}`, half(f), ctx, needBlock);
          edge(fork, r.in);
          edge(r.out, join);
        });
        cur = join;
      }
      for (const [k, b] of (bySlot.post_ffn || []).entries()) step(blockNode(P, `${P}/pf${k}${sx}`, half(b), ctx, needBlock).in);
      if (ffns.length || main || one("pre_ffn")) {
        const a2 = plus(`${P}/add2${sx}`);
        edge(stream1, a2, { cls: "res", label: t("g.residual") });
        step(a2);
        lastAdd = a2;
      }
    }
    if (shortcut) {                                       // ScMoE: starts after the first attention
      const r = blockNode(P, `${P}/shortcut`, shortcut, { ...ctx, labelPrefix: "" }, needBlock);
      edge(scFrom || din, r.in, { cls: "aux", label: t("g.shortcut") });
      edge(r.out, lastAdd || dout, { cls: "aux", label: t("g.moe_output") });
    }
    for (const b of bySlot.other || []) step(blockNode(P, `${P}/o-${b.block}`, b, ctx, needBlock).in);
    if (one("mtp_out")) step(blockNode(P, `${P}/mtp_out`, one("mtp_out"), ctx, needBlock).in);
    if (sig.unrecognised && sig.unrecognised.length) {
      step(add(P, { id: `${P}/unknown`, kind: "block", category: "unknown", label: t("cat.unknown"),
                    sub: sig.unrecognised.slice(0, 2).join(", ") + (sig.unrecognised.length > 2 ? " …" : ""),
                    modules: sig.unrecognised, part: ctx.part }));
    }
    step(dout);
  }

  function sigTitle(sig) {
    const names = [];
    const mix = sig.blocks.filter((b) => b.slot === "mixer");
    const main = mix.find((b) => !b.attach) || mix[0];
    const csa2 = /^CSA2 (\w+) · ratio (\d+)/.exec(sig.layer_type || "");
    if (csa2) names.push(`CSA2 ${csa2[1]}${csa2[2] !== "1" ? ` (${csa2[2]}:1)` : ""}`);     // V4.1: the mode says what the layer computes
    else if (main) names.push(blockDef(main.block).short + mix.filter((b) => b !== main).map((b) => " + " + blockDef(b.block).short).join(""));
    for (const b of sig.blocks.filter((b) => b.slot === "ffn" || b.slot === "shortcut")) names.push(blockDef(b.block).short);
    if (/^sliding window only/.test(sig.layer_type || "")) names[0] = (names[0] || "") + t("g.title_sliding_only");
    else if (/sliding|local|swa/i.test(sig.layer_type || "")) names[0] = (names[0] || "") + t("g.title_sliding");
    for (const b of sig.blocks.filter((b) => b.slot === "extra")) names.push(blockDef(b.block).short);
    if (sig.blocks.some((b) => b.slot === "mtp_in")) names.unshift("MTP");
    if (sig.unrecognised?.length) names.push("?");
    return names.join(" · ") || t("level.2");
  }
  const sigParams = (sig) => sig.blocks.reduce((a, b) => a + (b.params || 0), 0);

  // ------------------------------------------------ layer groups
  const firstOf = new Map();       // `${part}:${sig}` -> first layer range with that signature
  function runNode(parentId, part, run, needRun, needBlock, struct, suffix = "") {
    const sig = struct.signatures[run.sig];
    const id = `L:${part}:${run.layers[0]}${suffix}`;
    const n = run.layers[1] - run.layers[0] + 1;
    const key = `${part}:${run.sig}`;
    const rep = !firstOf.has(key);
    if (rep) firstOf.set(key, run.layers);
    const open = isOpen(id, rep ? needRun : 99);
    const per = sigParams(sig);
    add(parentId, {
      id, kind: "segment", part, sig: run.sig, layers: run.layers, count: n,
      label: (open ? t("g.layer_sig", { sig: run.sig }) : "") + sigTitle(sig) + (n > 1 ? `  ×${n}` : ""),
      sub: `${layersLabel(...run.layers)}${n > 1 ? " · " + t("g.per_layer", { p: fmtParams(per) }) : ""}`
        + (rep ? "" : " · " + t("g.same_as", { layers: layersLabel(...firstOf.get(key)) })),
      params: per * n, paramText: fmtParams(per * n), category: "segment", expandable: true, open,
    });
    if (open) layerChildren(id, sig, { part, layers: run.layers, count: n }, needBlock);
    return id;
  }

  // A group of similar stretches of layers (same order of layer types, different repeat counts)
  function groupNode(parentId, part, g, struct, needRun, needBlock) {
    const id = `G:${part}:${g.layers[0]}`;
    const open = isOpen(id, needRun);
    const desc = (it) => it.type === "run" ? `${it.sig}${it.n > 1 ? "×" + it.n : ""}`
      : `(${it.unit.map((u) => u.sig).join(" ")})×${it.reps}`;
    const range = (j) => {                        // "(E M)×4–5" when the count varies between members
      const vals = g.members.map((m) => (m[j].type === "repeat" ? m[j].reps : m[j].n));
      const lo = Math.min(...vals), hi = Math.max(...vals);
      const it = g.members[0][j];
      const base = it.type === "run" ? it.sig : `(${it.unit.map((u) => u.sig).join(" ")})`;
      return lo === hi ? desc(it) : `${base}×${lo}–${hi}`;
    };
    const shape = g.members[0].map((_, j) => range(j)).join(" → ");
    const nLayers = g.layers[1] - g.layers[0] + 1;
    let params = 0;
    for (let l = g.layers[0]; l <= g.layers[1]; l++) params += sigParams(struct.signatures[struct.strip[l]]);
    add(parentId, {
      id, kind: "repeat", part, layers: g.layers, count: g.reps,
      label: open ? t("g.similar_groups", { n: g.reps }) : `[${shape}] ×${g.reps}`,
      sub: `${layersLabel(...g.layers)} · ${t("g.n_layers", { n: nLayers })} · ${t("g.each_group", { shape })}`,
      params, paramText: fmtParams(params), category: "segment", expandable: true, open,
    });
    if (open) {                                     // show the first group; the others differ only in counts
      const inner = items(id, part, struct, needRun, needBlock, g.members[0]);
      let prev = dot(id, `${id}/in`);
      for (const c of inner) { edge(prev, c); prev = c; }
      edge(prev, dot(id, `${id}/out`));
      meta.get(id).sub += " · " + t("g.showing_first", { layers: layersLabel(...g.members[0][0].layers.slice(0, 1).concat(g.members[0][g.members[0].length - 1].layers[1])) });
    }
    return id;
  }

  function items(parentId, part, struct, needRun, needBlock, list = null) {
    const ids = [];
    for (const it of list || compressGroups(compressRuns(struct.segments))) {
      if (it.type === "group") {
        ids.push(groupNode(parentId, part, it, struct, needRun, needBlock));
        continue;
      }
      if (it.type === "run") {
        ids.push(runNode(parentId, part, it, needRun, needBlock, struct));
        continue;
      }
      const id = `R:${part}:${it.layers[0]}`;
      const fresh = it.unit.some((u) => !firstOf.has(`${part}:${u.sig}`));
      const open = isOpen(id, fresh ? needRun : 99);
      const unitTitle = it.unit.map((u) => `${u.sig}${u.n > 1 ? "×" + u.n : ""}`).join(" → ");
      const per = it.unit.reduce((a, u) => a + sigParams(struct.signatures[u.sig]) * u.n, 0);
      add(parentId, {
        id, kind: "repeat", part, layers: it.layers, count: it.reps,
        label: open ? t("g.repeat", { n: it.reps }) : `(${unitTitle}) ×${it.reps}`,
        sub: `${layersLabel(...it.layers)} · ${it.unit.map((u) => u.sig + ": " + sigTitle(struct.signatures[u.sig])).join("; ")}`,
        params: per * it.reps, paramText: fmtParams(per * it.reps), category: "segment", expandable: true, open,
        unit: it.unit,
      });
      if (open) {
        let prev = dot(id, `${id}/in`);
        const rids = [];
        it.unit.forEach((u, k) => {
          const rid = runNode(id, part, u, needRun, needBlock, struct, `#${k}`);
          meta.get(rid).sub = t("g.per_repeat", { n: u.n, reps: it.reps });
          edge(prev, rid);
          prev = rid;
          rids.push(rid);
        });
        edge(prev, dot(id, `${id}/out`));
        if (part === "language") shareEdges(rids);
      }
      ids.push(id);
    }
    return ids;
  }

  function topBlock(parentId, part, b, k) {
    return blockNode(parentId, `T:${part}:${b.block}:${k}`, b, { part, count: 1 }, 99).in;
  }

  // ------------------------------------------------ assemble
  const S = model.structure || {};
  const lang = S.language || { top: [], segments: [], signatures: {} };
  const topByBlock = (part) => {
    const m = {};
    (S[part]?.top || []).forEach((b, k) => { (m[b.block] ||= []).push([b, k]); });
    return m;
  };
  const lt = topByBlock("language");

  const tin = add("root", { id: "io:in", kind: "io", label: t("g.input_tokens"), sub: t("g.vocab", { n: cfg.vocab ?? "?" }), category: "io" });
  let cur = tin;
  const chain = (id, label) => { edge(cur, id, { label }); cur = id; };
  for (const [b, k] of lt.embedding || []) chain(topBlock("root", "language", b, k));
  const first = cur;
  const typeAt = (l) => lang.signatures[lang.strip[l - (lang.layer_ids?.[0] || 0)]]?.layer_type || "";
  // CSA2 (DeepSeek-V4.1): one dashed edge from each Full layer (it compresses KV and runs the indexer)
  // to the following stretches of layers that read its cache, instead of one edge per layer
  function shareEdges(ids) {
    let src = null;
    for (const id of ids) {
      const [a, b] = meta.get(id).layers;
      if (/^CSA2 Full/.test(typeAt(a)) && a === b) { src = id; continue; }
      if (src && /^CSA2 (Reuse|Reindex)/.test(typeAt(a))) {
        const all = [];
        for (let l = a; l <= b; l++) all.push(typeAt(l));
        edge(src, id, { cls: "aux", label: all.some((x) => /Reindex/.test(x)) ? t("g.shared_kv") : t("g.shared_kv_topk") });
      }
      if (!/^CSA2/.test(typeAt(a))) src = null;
    }
  }
  if (lang.ced) {
    // Causal encoder-decoder: two stages; the decoder's global KV is built from the encoder's output
    const stage = (key, [a, b], label, sub) => {
      const id = `S:language:${key}`;
      const segs = lang.segments.filter((s) => s.layers[0] >= a && s.layers[1] <= b);
      let params = 0;
      for (let l = a; l <= b; l++) params += sigParams(lang.signatures[lang.strip[l]]);
      add("root", { id, kind: "repeat", part: "language", layers: [a, b], count: 1, label, sub: `${layersLabel(a, b)} · ${sub}`,
                    params, paramText: fmtParams(params), category: "segment", expandable: true, open: isOpen(id, 1) });
      if (isOpen(id, 1)) {
        const inner = items(id, "language", lang, 2, 3, compressGroups(compressRuns(segs)));
        let prev = dot(id, `${id}/in`);
        for (const c of inner) { edge(prev, c); prev = c; }
        edge(prev, dot(id, `${id}/out`));
        shareEdges(inner);
      }
      return id;
    };
    const enc = stage("encoder", lang.ced.encoder, t("g.ced_encoder"), t("g.ced_encoder_sub"));
    chain(enc, `[B, T, ${cfg.hidden ?? "?"}]`);
    const dec = stage("decoder", lang.ced.decoder, t("g.ced_decoder"), t("g.ced_decoder_sub"));
    chain(dec, t("g.encoder_output"));
  } else if (lang.loop) {
    // Looped transformer (Inkling 2 Mini, GLM-5.4): layers before the loop, the loop container, layers after it
    const [a, b] = lang.loop.layers;
    const run = (segs) => items("root", "language", lang, 2, 3, compressGroups(compressRuns(segs)));
    const cut = (lo, hi) => lang.segments.filter((s) => s.layers[0] >= lo && s.layers[1] <= hi);
    const pre = run(cut(-1, a - 1));
    pre.forEach((id, k) => chain(id, k === 0 ? `[B, T, ${cfg.hidden ?? "?"}]` : undefined));
    const id = "S:language:loop";
    let params = 0;
    for (let l = a; l <= b; l++) params += sigParams(lang.signatures[lang.strip[l - (lang.layer_ids?.[0] || 0)]]);
    const open = isOpen(id, 1);
    add("root", { id, kind: "repeat", part: "language", layers: [a, b], count: lang.loop.passes,
                  label: t("g.loop", { n: lang.loop.passes }), sub: `${layersLabel(a, b)} · ${t("g.loop_sub", { n: lang.loop.passes })}`,
                  params, paramText: fmtParams(params), category: "loop", expandable: true, open });
    if (open) {
      const din = dot(id, `${id}/in`);
      let prev = din;
      const reader = (lt.loop_message || []).map(([blk, k]) => {
        const rid = topBlock(id, "language", blk, k);
        Object.assign(meta.get(rid), { label: t("g.loop_reader"), sub: t("g.loop_reader_sub") });
        return rid;
      });
      const inner = items(id, "language", lang, 2, 3, compressGroups(compressRuns(cut(a, b))));
      for (const c of inner) { edge(prev, c); prev = c; }
      for (const [blk, k] of lt.loop_gate || []) {  // GLM-5.4: a gate blends each pass's output into the state it started from
        const gid = topBlock(id, "language", blk, k);
        edge(prev, gid);
        edge(din, gid, { cls: "res", label: t("g.loop_state") });
        prev = gid;
      }
      const dout = dot(id, `${id}/out`);
      edge(prev, dout);
      if (!reader.length) edge(dout, inner[0], { cls: "loop", label: lang.loop.window ? t("g.loop_back_kv", { w: lang.loop.window }) : t("g.loop_back") });
      for (const r of reader) {                     // messages from the previous pass feed every loop layer
        edge(dout, r, { cls: "loop", label: t("g.loop_back") });
        edge(r, inner[0], { cls: "loop", label: t("g.loop_messages") });
      }
    }
    chain(id);
    for (const x of run(cut(b + 1, 1e9))) chain(x);
  } else {
    const ids = items("root", "language", lang, 2, 3);
    ids.forEach((id, k) => chain(id, k === 0 ? `[B, T, ${cfg.hidden ?? "?"}]` : undefined));
    shareEdges(ids);
  }
  const lastLayer = cur;
  for (const [b, k] of lt.hyper_connection || []) chain(topBlock("root", "language", b, k));
  for (const blk of Object.keys(lt)) {             // other merge-before-the-head blocks (attention residuals)
    if (blk === "hyper_connection") continue;
    for (const [b, k] of lt[blk]) if (b.role === "head") chain(topBlock("root", "language", b, k));
  }
  for (const [b, k] of lt.final_norm || []) chain(topBlock("root", "language", b, k));
  for (const [b, k] of lt.lm_head || []) chain(topBlock("root", "language", b, k));
  if (!lt.lm_head && lt.embedding) {
    chain(add("root", { id: "T:language:tied_head", kind: "block", category: "head", label: t("g.tied_head"),
                        sub: t("g.tied_head_sub"), part: "language" }));
  }
  for (const blk of Object.keys(lt)) {
    if (["embedding", "hyper_connection", "final_norm", "lm_head"].includes(blk)) continue;
    for (const [b, k] of lt[blk]) if (!["head", "loop_entry", "loop_gate"].includes(b.role)) chain(topBlock("root", "language", b, k));
  }
  if (lang.top_unrecognised?.length) {
    chain(add("root", { id: "T:language:unknown", kind: "block", category: "unknown", label: t("cat.unknown"),
                        sub: lang.top_unrecognised.slice(0, 2).join(", "), modules: lang.top_unrecognised, part: "language" }));
  }
  chain(add("root", { id: "io:out", kind: "io", label: t("g.next_logits"), category: "io" }));

  // side parts: vision / audio feed the embedding stream; MTP reads the last hidden state
  for (const part of ["vision", "audio", "mtp", "draft"]) {
    const st = S[part];
    if (!st || (!st.segments.length && !st.top.length)) continue;
    const id = `P:${part}`;
    const open = isOpen(id, 2);
    const tp = st.top.reduce((a, b) => a + b.params, 0);
    const lp = st.segments.reduce((a, s) => a + sigParams(st.signatures[s.sig]) * (s.layers[1] - s.layers[0] + 1), 0);
    const nl = st.segments.reduce((a, s) => a + s.layers[1] - s.layers[0] + 1, 0);
    add("root", { id, kind: "part", part, label: SIDE_PARTS(part), category: part === "mtp" || part === "draft" ? "mtp" : "vision",
                  sub: t("g.n_layers", { n: nl }), params: tp + lp, paramText: fmtParams(tp + lp),
                  expandable: true, open });
    if (open) {
      const pt = topByBlock(part);
      let pc = dot(id, `${id}/in`);
      const pchain = (x) => { edge(pc, x); pc = x; };
      const before = ["patch_embed", "mtp_input"];         // inputs go before the layers
      for (const blk of before) for (const [b, k] of pt[blk] || []) pchain(topBlock(id, part, b, k));
      for (const x of items(id, part, st, 3, 4)) pchain(x);
      for (const blk of Object.keys(pt)) {
        if (before.includes(blk)) continue;
        for (const [b, k] of pt[blk]) pchain(topBlock(id, part, b, k));
      }
      pchain(dot(id, `${id}/out`));
    }
    if (part === "mtp" || part === "draft") {
      edge(lastLayer, id, { cls: "aux", label: t("g.hidden_state") });
      const o = add("root", { id: `io:${part}`, kind: "io", label: t(part === "mtp" ? "g.extra_logits" : "g.draft_tokens"), category: "io" });
      edge(id, o, { cls: "aux" });
    } else {
      const src = add("root", { id: `io:${part}`, kind: "io", label: t(part === "vision" ? "g.images" : "g.audio"), category: "io" });
      edge(src, id);
      edge(id, first, { cls: "aux", label: t(part === "vision" ? "g.image_tokens" : "g.audio_tokens") });
    }
  }

  return place();

  // ------------------------------------------------ place each edge in its lowest common ancestor
  function place() {
  const ancestors = (id) => { const a = []; let p = parent.get(id); while (p) { a.push(p); p = parent.get(p); } return a; };
  for (const e of edges) {
    const as = ancestors(e.s);
    const bt = new Set(ancestors(e.t));
    const lca = as.find((x) => bt.has(x)) || "root";
    const elkEdge = { id: e.id, sources: [e.s], targets: [e.t] };
    if (e.label) {
      elkEdge.labels = [{ text: e.label, width: Math.ceil(measure(e.label, FONTS.edge)) + 6, height: 14 }];
      elkEdge.layoutOptions = { "elk.edgeLabels.placement": "CENTER" };
    }
    elkNodes.get(lca).edges ||= [];
    elkNodes.get(lca).edges.push(elkEdge);
  }
    return { elk: root, meta, edges, parent, deeper, shallower };
  }
}
