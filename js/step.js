// Liest Rohrgeometrie aus einer STEP-Datei (3D-Modell, z. B. aus Creo).
//
// Ein gebogenes Rohr besteht im 3D-Modell aus
//   - geraden Stücken: Zylinderflächen (Außenradius = halber Rohrdurchmesser)
//   - Bögen: Torusflächen (großer Radius = Biegeradius, kleiner Radius = Rohrradius)
// Die Biegepunkte P1, P2, … sind die Schnittpunkte der Mittellinien zweier benachbarter
// gerader Stücke. P0 und der letzte Punkt sind die Rohrenden.
//
// Danach werden die Punkte in das Koordinatensystem der Zeichnung gebracht:
//   Nullpunkt = P0, X = Richtung des ersten geraden Stücks,
//   erster Bogen in der X-Z-Ebene in Richtung −Z, Y = Z × X.
// (So ist es in der Zeichnung 15385003; ob das immer gilt, ist noch zu klären.)

const EPS_DIR = 1e-4;
const EPS_POS = 0.05; // mm

// ---------- kleine Vektor-Helfer ----------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.sqrt(dot(a, a));
const unit = (a) => mul(a, 1 / (len(a) || 1));
const distToLine = (p, L) => len(cross(sub(p, L.o), L.d));

// ---------- STEP-Datei lesen ----------
function parseEntities(text) {
  const dm = /(^|[\s;])DATA\s*;/i.exec(text);
  if (!dm) {
    const head = text.slice(0, 60).replace(/[^\x20-\x7e]/g, '·').trim();
    throw new Error(text.length < 20
      ? 'Die Datei ist leer oder nicht vollständig geladen. Bitte die Datei erst komplett herunterladen (z. B. in WhatsApp/Mail öffnen und speichern) und dann nochmal wählen.'
      : `Das ist keine gültige STEP-Datei (Abschnitt DATA fehlt). Dateianfang: „${head}“`);
  }
  const start = dm.index;
  const body = text.slice(start);
  const ents = new Map();
  const re = /#(\d+)\s*=\s*([A-Z_0-9]*)\s*\(([\s\S]*?)\)\s*;/g;
  let m;
  while ((m = re.exec(body))) ents.set(+m[1], { type: m[2], args: m[3] });
  return ents;
}
const numsIn = (s) => (s.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[Ee][-+]?\d+)?/g) || []).map(Number);
const refsIn = (s) => (s.match(/#(\d+)/g) || []).map((r) => +r.slice(1));

function coords(ents, id) {
  const e = ents.get(id);
  return numsIn(e.args.slice(e.args.indexOf(',') + 1)).slice(0, 3);
}
function placement(ents, id) {
  const r = refsIn(ents.get(id).args);
  return { o: coords(ents, r[0]), z: unit(coords(ents, r[1])) };
}
function lastNums(args, n) {
  const all = numsIn(args.slice(args.lastIndexOf('#')).replace(/^#\d+/, ''));
  return all.slice(-n);
}

// ---------- Geometrie ----------
/** Nächste Punkte zweier Geraden; gibt Mittelpunkt und Abstand zurück. */
function closest(L1, L2) {
  const w = sub(L1.o, L2.o);
  const a = dot(L1.d, L1.d), b = dot(L1.d, L2.d), c = dot(L2.d, L2.d);
  const d = dot(L1.d, w), e = dot(L2.d, w);
  const den = a * c - b * b;
  if (Math.abs(den) < 1e-12) return null; // parallel
  const s = (b * e - c * d) / den;
  const t = (a * e - b * d) / den;
  const p1 = add(L1.o, mul(L1.d, s));
  const p2 = add(L2.o, mul(L2.d, t));
  return { p: mul(add(p1, p2), 0.5), gap: len(sub(p1, p2)) };
}

/**
 * Wertet die STEP-Datei aus.
 * Rückgabe: { name, diameter, radius, modelPoints: [[x,y,z]…], warnings }
 */
export function parseStep(text) {
  const ents = parseEntities(text);
  const warnings = [];

  // Längeneinheit prüfen
  const unitTxt = [...ents.values()].filter((e) => /LENGTH_UNIT|SI_UNIT/.test(e.type + e.args)).map((e) => e.args).join(' ');
  if (/INCH/i.test(text) && !/\.MILLI\./.test(unitTxt + text)) {
    warnings.push('Die STEP-Datei scheint in Zoll zu sein – bitte Werte prüfen.');
  }

  const product = [...ents.values()].find((e) => e.type === 'PRODUCT');
  const name = product ? (product.args.match(/'([^']*)'/) || [])[1] || '' : '';

  // Zylinder und Tori einsammeln
  const cyls = [];
  const tori = [];
  for (const [id, e] of ents) {
    if (e.type === 'CYLINDRICAL_SURFACE') {
      const [r] = lastNums(e.args, 1);
      cyls.push({ id, r, ...placement(ents, refsIn(e.args)[0]) });
    } else if (e.type === 'TOROIDAL_SURFACE') {
      const [R, r] = lastNums(e.args, 2);
      tori.push({ id, R, r, ...placement(ents, refsIn(e.args)[0]) });
    }
  }
  if (!tori.length) {
    throw new Error('In der STEP-Datei wurden keine Rohrbögen gefunden. Vielleicht ist das Rohr anders modelliert – bitte die Datei schicken, dann baue ich das ein.');
  }

  // Rohrradius: kleiner Torus-Radius, zu dem es auch Zylinder gibt (größter = außen)
  const tubeRadii = [...new Set(tori.map((t) => +t.r.toFixed(4)))]
    .filter((r) => cyls.some((c) => Math.abs(c.r - r) < 1e-4))
    .sort((a, b) => b - a);
  if (!tubeRadii.length) throw new Error('Rohrradius konnte nicht bestimmt werden.');
  const rOut = tubeRadii[0];
  const rIn = tubeRadii.length > 1 ? tubeRadii[tubeRadii.length - 1] : null;

  const bendRadii = [...new Set(tori.filter((t) => Math.abs(t.r - rOut) < 1e-4).map((t) => +t.R.toFixed(3)))];
  const radius = bendRadii[0];
  if (bendRadii.length > 1) warnings.push(`Das Rohr hat unterschiedliche Biegeradien (${bendRadii.join(', ')} mm) – verwendet wird ${radius} mm.`);

  // Gerade Stücke: Zylinder mit Außenradius, gleiche Achse = ein Stück
  const lines = [];
  for (const c of cyls.filter((x) => Math.abs(x.r - rOut) < 1e-4)) {
    const L = lines.find((l) => Math.abs(Math.abs(dot(l.d, c.z)) - 1) < EPS_DIR && distToLine(c.o, l) < EPS_POS);
    if (!L) lines.push({ o: c.o, d: c.z });
  }

  // Bögen (ein Bogen besteht oft aus 2 Teilflächen → zusammenfassen)
  const bends = [];
  for (const t of tori.filter((x) => Math.abs(x.r - rOut) < 1e-4)) {
    if (!bends.some((b) => len(sub(b.o, t.o)) < EPS_POS && Math.abs(Math.abs(dot(b.z, t.z)) - 1) < EPS_DIR)) bends.push(t);
  }

  // Zu jedem Bogen die zwei tangentialen geraden Stücke finden
  const links = [];
  for (const b of bends) {
    const touching = lines
      .map((L, i) => ({ i, L }))
      .filter(({ L }) => Math.abs(dot(L.d, b.z)) < 1e-3                     // senkrecht zur Torusachse
        && Math.abs(dot(sub(L.o, b.o), b.z)) < EPS_POS                         // in der Bogenebene
        && Math.abs(distToLine(b.o, L) - b.R) < EPS_POS * 4);                  // im Abstand Biegeradius
    if (touching.length !== 2) {
      warnings.push('Ein Rohrbogen konnte nicht eindeutig zugeordnet werden – bitte Werte prüfen.');
      continue;
    }
    const x = closest(touching[0].L, touching[1].L);
    if (!x) continue;
    if (x.gap > EPS_POS) warnings.push('Zwei Rohrstücke schneiden sich nicht genau – Punkt angenähert.');
    links.push({ a: touching[0].i, b: touching[1].i, p: x.p });
  }

  // Kette bilden: Rohr = Folge Stück–Bogen–Stück–…
  const deg = new Map();
  for (const l of links) { deg.set(l.a, (deg.get(l.a) || 0) + 1); deg.set(l.b, (deg.get(l.b) || 0) + 1); }
  const ends = [...deg.entries()].filter(([, n]) => n === 1).map(([i]) => i);
  if (ends.length !== 2) throw new Error('Der Rohrverlauf konnte nicht eindeutig bestimmt werden (Verzweigung oder unterbrochenes Rohr).');

  const order = [ends[0]];
  const vertices = [];
  const used = new Set();
  let cur = ends[0];
  while (true) {
    const next = links.find((l, k) => !used.has(k) && (l.a === cur || l.b === cur));
    if (!next) break;
    used.add(links.indexOf(next));
    vertices.push(next.p);
    cur = next.a === cur ? next.b : next.a;
    order.push(cur);
  }

  // Rohrenden: am weitesten vom Bogen entfernter Punkt auf der Rohrwand (innen bevorzugt,
  // weil Überwurfmuttern außen denselben Durchmesser haben können)
  const allPts = [...ents.entries()].filter(([, e]) => e.type === 'CARTESIAN_POINT').map(([id]) => coords(ents, id));
  const endPoint = (lineIdx, vertex) => {
    const L = lines[lineIdx];
    for (const r of [rIn, rOut].filter((x) => x != null)) {
      const proj = allPts
        .filter((p) => Math.abs(distToLine(p, L) - r) < 1e-3)
        .map((p) => dot(sub(p, vertex), L.d));
      if (!proj.length) continue;
      // Das gerade Stück liegt ganz auf einer Seite des Biegepunkts; das Ende ist der
      // am weitesten entfernte Punkt.
      const far = proj.reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), 0);
      return add(vertex, mul(L.d, far));
    }
    return null;
  };
  const p0 = endPoint(order[0], vertices[0]);
  const pN = endPoint(order[order.length - 1], vertices[vertices.length - 1]);
  if (!p0 || !pN) throw new Error('Die Rohrenden konnten nicht bestimmt werden.');

  return {
    name,
    diameter: +(2 * rOut).toFixed(3),
    radius,
    modelPoints: [p0, ...vertices, pN],
    warnings,
  };
}

/**
 * Bringt die Punkte ins Koordinatensystem der Zeichnung (siehe oben).
 */
export function toDrawingFrame(points) {
  const P0 = points[0];
  const X = unit(sub(points[1], P0));
  let Z = null;
  for (let i = 2; i < points.length && !Z; i++) {
    const v = sub(points[i], points[i - 1]);
    const perp = sub(v, mul(X, dot(v, X)));
    if (len(perp) > 1e-6) Z = mul(unit(perp), -1);
  }
  if (!Z) { // gerades Rohr
    Z = Math.abs(X[2]) < 0.9 ? unit(cross(cross(X, [0, 0, 1]), X)) : [1, 0, 0];
  }
  const Y = cross(Z, X);
  const r3 = (v) => Math.round(v * 1000) / 1000 || 0;
  return points.map((p) => {
    const d = sub(p, P0);
    return { x: r3(dot(d, X)), y: r3(dot(d, Y)), z: r3(dot(d, Z)) };
  });
}
