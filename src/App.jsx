import React, { useState, useMemo, useEffect } from "react";
import {
  MAX_TAUX_RETRAIT,
  groupYears,
  runSim,
  scaleRetraits,
  solveMaxRetrait,
} from "./sim.js";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  ReferenceDot,
} from "recharts";

/* ------------------------------------------------------------------ */
/*  Palette & helpers                                                  */
/* ------------------------------------------------------------------ */
const C = {
  ink: "#12241D",
  paper: "#F2F5F3",
  card: "#FFFFFF",
  line: "#DCE4E0",
  muted: "#5C6C65",
  growth: "#0E7C6B",
  gold: "#C0872B",
  danger: "#B4472E",
};

const uid = () => Math.random().toString(36).slice(2, 9);

// Âge (en années) calculé à partir d'une date de naissance ISO.
const ageFromBirth = (iso) => {
  const b = new Date(iso);
  if (isNaN(b.getTime())) return 0;
  const now = new Date();
  let a = now.getFullYear() - b.getFullYear();
  const m = now.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < b.getDate())) a--;
  return Math.max(0, a);
};

const eur = (n) =>
  new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 0,
  }).format(Math.round(n || 0));

const eurShort = (n) => {
  const v = Math.abs(n);
  if (v >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(".", ",")} M€`;
  if (v >= 1_000) return `${Math.round(n / 1000)} k€`;
  return `${Math.round(n)} €`;
};

const pct = (x) => x.toString().replace(".", ",");


/* ------------------------------------------------------------------ */
/*  Champs                                                             */
/* ------------------------------------------------------------------ */
function Field({ label, value, onChange, suffix, min = 0, step = 1 }) {
  return (
    <label className="fld">
      <span className="fld-l">{label}</span>
      <span className="fld-box">
        <input
          type="number"
          inputMode="decimal"
          value={value}
          min={min}
          step={step}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        {suffix && <em>{suffix}</em>}
      </span>
    </label>
  );
}

function RateField({ label, value, onChange, max = 15 }) {
  return (
    <label className="fld">
      <span className="fld-l">
        {label}
        <b>{pct(value)} %</b>
      </span>
      <input
        className="rng"
        type="range"
        min={0}
        max={max}
        step={0.1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

/* Ligne de flux en euros : montant / fréquence / augmentation annuelle */
function FluxRow({ item, onChange, onRemove }) {
  return (
    <div className="flux">
      <span className="flux-cell">
        <input
          type="number"
          inputMode="decimal"
          value={item.montant}
          step={50}
          onChange={(e) => onChange({ montant: Number(e.target.value) })}
        />
        <em>€</em>
      </span>
      <select
        value={item.freq}
        onChange={(e) => onChange({ freq: e.target.value })}
      >
        <option value="mois">/ mois</option>
        <option value="an">/ an</option>
      </select>
      <span className="flux-cell">
        <input
          type="number"
          inputMode="decimal"
          value={item.augmentation}
          step={0.5}
          onChange={(e) => onChange({ augmentation: Number(e.target.value) })}
        />
        <em>%/an</em>
      </span>
      <button className="flux-x" onClick={onRemove} title="Supprimer">
        ×
      </button>
    </div>
  );
}

function FluxList({ items, setItems, addLabel }) {
  const change = (id, patch) =>
    setItems(items.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  const remove = (id) => setItems(items.filter((it) => it.id !== id));
  const add = () =>
    setItems([
      ...items,
      { id: uid(), montant: 100, freq: "mois", augmentation: 0 },
    ]);

  return (
    <div className="flist">
      {items.length > 0 && (
        <div className="flux-hd">
          <span>Montant</span>
          <span>Fréquence</span>
          <span>Augmentation</span>
          <span />
        </div>
      )}
      {items.map((it) => (
        <FluxRow
          key={it.id}
          item={it}
          onChange={(patch) => change(it.id, patch)}
          onRemove={() => remove(it.id)}
        />
      ))}
      <button className="flux-add" onClick={add}>
        + {addLabel}
      </button>
    </div>
  );
}


/* ------------------------------------------------------------------ */
/*  App                                                                */
/* ------------------------------------------------------------------ */
export default function App() {
  // Phase 1 — épargne
  // Âge prérempli depuis la date de naissance (toujours à jour), modifiable.
  const [age, setAge] = useState(() => ageFromBirth("1985-05-06"));
  const [capital, setCapital] = useState(10000);
  const [tauxEpargne, setTauxEpargne] = useState(6);
  const [compound, setCompound] = useState("mois"); // jour | mois | an
  const [depots, setDepots] = useState([
    { id: uid(), montant: 500, freq: "mois", augmentation: 1 },
    { id: uid(), montant: 5000, freq: "an", augmentation: 0 },
  ]);
  const [retraitsP1, setRetraitsP1] = useState([]);

  // Phase 2 — retraite
  const [ageBascule, setAgeBascule] = useState(62);
  const [tauxRendRetraite, setTauxRendRetraite] = useState(3.5);
  const [dureeRetraite, setDureeRetraite] = useState(30);
  const [modeRetrait, setModeRetrait] = useState("pct"); // pct | euro
  const [tauxRetrait, setTauxRetrait] = useState(4);
  const [retraitsP2, setRetraitsP2] = useState([
    { id: uid(), montant: 2000, freq: "an", augmentation: 0 },
  ]);
  // Sert de cible au bouton « retrait max » : préserver le capital en pouvoir
  // d'achat, pas seulement en euros courants.
  const [inflation, setInflation] = useState(2);

  // Années dépliées dans le tableau de détail (index d'année)
  const [ouvertes, setOuvertes] = useState(() => new Set());

  const params = useMemo(
    () => ({
      age,
      capital,
      tauxEpargne,
      compound,
      depots,
      retraitsP1,
      ageBascule,
      tauxRendRetraite,
      dureeRetraite,
      modeRetrait,
      tauxRetrait,
      retraitsP2,
    }),
    [
      age,
      capital,
      tauxEpargne,
      compound,
      depots,
      retraitsP1,
      ageBascule,
      tauxRendRetraite,
      dureeRetraite,
      modeRetrait,
      tauxRetrait,
      retraitsP2,
    ]
  );

  const sim = useMemo(() => runSim(params), [params]);
  const annees = useMemo(() => groupYears(sim.months), [sim]);

  const {
    points,
    pot,
    ageRetraite,
    totalContrib,
    totalInterest,
    finalBalance,
    depletedAge,
    revenuDebut,
    revenuFin,
  } = sim;

  const revenuVariable = Math.abs(revenuDebut - revenuFin) >= 1;

  // Capital de bascule réévalué de l'inflation : ce que le pot doit valoir en
  // fin de retraite pour n'avoir rien perdu en pouvoir d'achat.
  const cibleCapital = pot * Math.pow(1 + inflation / 100, dureeRetraite);
  const capitalPreserve = !depletedAge && finalBalance >= cibleCapital - 1;

  const maxRetrait = useMemo(() => {
    if (!(pot > 0) || dureeRetraite <= 0) return { ok: false, reason: "nopot" };
    return solveMaxRetrait(params, cibleCapital);
  }, [params, pot, dureeRetraite, cibleCapital]);

  const appliquerMax = () => {
    if (!maxRetrait.ok) return;
    if (modeRetrait === "pct") setTauxRetrait(maxRetrait.taux);
    else setRetraitsP2(scaleRetraits(retraitsP2, maxRetrait.scale));
  };

  const maxHint = !maxRetrait.ok ? (
    maxRetrait.reason === "impossible" ? (
      <>
        Hors d'atteinte : même sans aucun retrait, un rendement de{" "}
        {pct(tauxRendRetraite)} % ne suit pas une inflation de {pct(inflation)} %.
      </>
    ) : maxRetrait.reason === "nobase" ? (
      <>
        Ajoutez d'abord un retrait : le bouton met vos montants à l'échelle, il
        n'en invente pas.
      </>
    ) : (
      <>Aucun capital à la bascule : rien à régler.</>
    )
  ) : (
    <>
      Maximum :{" "}
      <b>
        {modeRetrait === "pct"
          ? `${pct(maxRetrait.taux)} %/an`
          : `${eur(maxRetrait.retraitAn1)}/an la 1re année`}
      </b>
      {maxRetrait.clamped && " (plafond du curseur)"} — de quoi laisser{" "}
      {eur(cibleCapital)} à {sim.dureeMaxAge} ans, soit les {eur(pot)}{" "}
      d'aujourd'hui après {pct(inflation)} % d'inflation par an.
    </>
  );

  const toutOuvert = annees.length > 0 && ouvertes.size === annees.length;
  const basculerAnnee = (yi) =>
    setOuvertes((prev) => {
      const next = new Set(prev);
      if (next.has(yi)) next.delete(yi);
      else next.add(yi);
      return next;
    });
  const basculerTout = () =>
    setOuvertes(toutOuvert ? new Set() : new Set(annees.map((y) => y.yearIdx)));

  const synthese = depletedAge ? (
    <>
      À <b>{ageRetraite} ans</b> vous disposez de <b>{eur(pot)}</b>. Vos retraits
      représentent <b>{eur(revenuDebut)}/mois</b>, mais le capital s'épuise vers{" "}
      <b style={{ color: C.danger }}>{Math.floor(depletedAge)} ans</b>.
    </>
  ) : (
    <>
      À <b>{ageRetraite} ans</b> vous disposez de <b>{eur(pot)}</b>. Vos retraits
      représentent <b>{eur(revenuDebut)}/mois</b>
      {revenuVariable && <> (→ {eur(revenuFin)} en fin)</>} et il reste{" "}
      <b style={{ color: C.growth }}>{eur(finalBalance)}</b> à {sim.dureeMaxAge}{" "}
      ans.
    </>
  );

  return (
    <div className="wrap">
      <style>{css}</style>

      <header className="hd">
        <div className="hd-eyebrow">Épargne · Palier · Retraite</div>
        <h1>Simulateur de rente</h1>
        <p className="hd-sub">
          Composez vos dépôts et vos retraits, franchissez le palier retraite, et
          visualisez l'évolution de votre capital.
        </p>
      </header>

      <div className="grid">
        {/* -------- Réglages -------- */}
        <section className="panel">
          <div className="phase-tag" style={{ color: C.growth }}>
            <span className="dot" style={{ background: C.growth }} /> Phase 1 —
            Épargne
          </div>
          <Field label="Âge actuel" value={age} onChange={setAge} suffix="ans" />
          <Field
            label="Capital de départ"
            value={capital}
            onChange={setCapital}
            suffix="€"
            step={1000}
          />

          <div className="group">
            <div className="sub-l">Dépôts</div>
            <FluxList
              items={depots}
              setItems={setDepots}
              addLabel="Ajouter un dépôt"
            />
          </div>

          <div className="group">
            <div className="sub-l">Retraits (pendant l'épargne)</div>
            <FluxList
              items={retraitsP1}
              setItems={setRetraitsP1}
              addLabel="Ajouter un retrait"
            />
          </div>

          <RateField
            label="Rendement annuel"
            value={tauxEpargne}
            onChange={setTauxEpargne}
            max={26}
          />
          <div className="fld">
            <span className="fld-l">Capitalisation des intérêts</span>
            <div className="seg">
              {[
                ["jour", "Jour"],
                ["mois", "Mois"],
                ["an", "Année"],
              ].map(([v, l]) => (
                <button
                  key={v}
                  className={compound === v ? "on" : ""}
                  onClick={() => setCompound(v)}
                >
                  {l}
                </button>
              ))}
            </div>
          </div>

          <div className="sep" />

          <div className="phase-tag" style={{ color: C.gold }}>
            <span className="dot" style={{ background: C.gold }} /> Phase 2 —
            Palier retraite
          </div>
          <Field
            label="Âge de bascule retraite"
            value={ageBascule}
            onChange={setAgeBascule}
            suffix="ans"
          />
          <RateField
            label="Rendement pendant la retraite"
            value={tauxRendRetraite}
            onChange={setTauxRendRetraite}
            max={26}
          />
          <Field
            label="Durée de la retraite"
            value={dureeRetraite}
            onChange={setDureeRetraite}
            suffix="ans"
          />
          <RateField
            label="Inflation"
            value={inflation}
            onChange={setInflation}
            max={10}
          />

          <div className="group">
            <div className="sub-l">Retraits</div>
            <div className="seg" style={{ marginBottom: 12 }}>
              <button
                className={modeRetrait === "pct" ? "on" : ""}
                onClick={() => setModeRetrait("pct")}
              >
                % du solde
              </button>
              <button
                className={modeRetrait === "euro" ? "on" : ""}
                onClick={() => setModeRetrait("euro")}
              >
                Montants €
              </button>
            </div>
            {modeRetrait === "pct" ? (
              <>
                <RateField
                  label="Retrait annuel"
                  value={tauxRetrait}
                  onChange={setTauxRetrait}
                  max={MAX_TAUX_RETRAIT}
                />
                <p className="hint">
                  Chaque année, {pct(tauxRetrait)} % du solde du moment. Le
                  revenu varie mais le capital ne tombe jamais à zéro.
                </p>
              </>
            ) : (
              <FluxList
                items={retraitsP2}
                setItems={setRetraitsP2}
                addLabel="Ajouter un retrait"
              />
            )}

            <button
              className="maxbtn"
              onClick={appliquerMax}
              disabled={!maxRetrait.ok}
            >
              Régler au retrait maximum
            </button>
            <p className="hint">{maxHint}</p>
            <p className={`flag ${capitalPreserve ? "ok" : "ko"}`}>
              {capitalPreserve
                ? `Capital préservé : ${eur(finalBalance)} à ${sim.dureeMaxAge} ans, soit au moins les ${eur(pot)} d'aujourd'hui.`
                : depletedAge
                  ? `Capital épuisé vers ${Math.floor(depletedAge)} ans.`
                  : `Capital entamé : ${eur(finalBalance)} à ${sim.dureeMaxAge} ans, contre ${eur(cibleCapital)} pour ne rien perdre.`}
            </p>
          </div>
        </section>

        {/* -------- Résultats -------- */}
        <section className="results" id="resultats">
          <div className="synthese">{synthese}</div>

          <div className="stats">
            <Stat
              color={depletedAge ? C.danger : C.growth}
              label="Capital · début → fin de retraite"
              value={`${eur(pot)} → ${eur(finalBalance)}`}
              sub={
                depletedAge
                  ? `${ageRetraite} ans → épuisé à ${Math.floor(depletedAge)} ans`
                  : `${ageRetraite} ans → ${sim.dureeMaxAge} ans`
              }
            />
            <Stat
              color={C.gold}
              label="Retraits (par mois)"
              value={
                revenuVariable
                  ? `${eur(revenuDebut)} → ${eur(revenuFin)}`
                  : eur(revenuDebut)
              }
              sub={revenuVariable ? "début → fin de retraite" : "moyenne mensuelle"}
            />
            <Stat
              color={C.ink}
              label="Total versé"
              value={eur(totalContrib)}
              sub="capital + dépôts − retraits épargne"
            />
            <Stat
              color={C.growth}
              label="Intérêts générés"
              value={eur(totalInterest)}
              sub={`soit ${Math.round(
                (totalInterest / Math.max(totalContrib, 1)) * 100
              )} % du versé`}
            />
          </div>

          <div className="chart-card">
            <div className="chart-head">
              <span>
                <i style={{ background: C.growth }} /> Capital investi
              </span>
              <span>
                <i style={{ background: C.gold }} /> Intérêts composés
              </span>
              {depletedAge && (
                <span>
                  <i style={{ background: C.danger }} /> Épuisement
                </span>
              )}
            </div>
            <div style={{ width: "100%", height: 320 }}>
              <ResponsiveContainer>
                <AreaChart
                  data={points}
                  margin={{ top: 10, right: 12, left: 4, bottom: 0 }}
                >
                  <defs>
                    <linearGradient id="gCap" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={C.growth} stopOpacity={0.5} />
                      <stop offset="100%" stopColor={C.growth} stopOpacity={0.12} />
                    </linearGradient>
                    <linearGradient id="gInt" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={C.gold} stopOpacity={0.55} />
                      <stop offset="100%" stopColor={C.gold} stopOpacity={0.14} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke={C.line} vertical={false} />
                  <XAxis
                    dataKey="x"
                    type="number"
                    domain={["dataMin", "dataMax"]}
                    tickFormatter={(v) => `${Math.round(v)}`}
                    tick={{ fill: C.muted, fontSize: 12 }}
                    tickLine={false}
                    axisLine={{ stroke: C.line }}
                    label={{
                      value: "âge",
                      position: "insideBottomRight",
                      offset: -2,
                      fill: C.muted,
                      fontSize: 11,
                    }}
                  />
                  <YAxis
                    tickFormatter={eurShort}
                    tick={{ fill: C.muted, fontSize: 12 }}
                    tickLine={false}
                    axisLine={false}
                    width={54}
                  />
                  <Tooltip content={<ChartTip />} />
                  <ReferenceLine
                    x={ageRetraite}
                    stroke={C.gold}
                    strokeDasharray="4 4"
                    label={{
                      value: "▸ palier retraite",
                      position: "insideTop",
                      fill: C.gold,
                      fontSize: 11,
                      fontWeight: 600,
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="capital"
                    name="Capital investi"
                    stackId="a"
                    stroke={C.growth}
                    strokeWidth={2}
                    fill="url(#gCap)"
                    dot={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="interets"
                    name="Intérêts composés"
                    stackId="a"
                    stroke={C.gold}
                    strokeWidth={2}
                    fill="url(#gInt)"
                    dot={false}
                  />
                  {depletedAge && (
                    <ReferenceDot
                      x={Math.floor(depletedAge)}
                      y={0}
                      r={5}
                      fill={C.danger}
                      stroke="#fff"
                      strokeWidth={2}
                    />
                  )}
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          <DetailTable
            annees={annees}
            ouvertes={ouvertes}
            onToggle={basculerAnnee}
            onToggleAll={basculerTout}
            toutOuvert={toutOuvert}
          />
        </section>
      </div>

      <StickyResult pot={pot} revenu={revenuDebut} alerte={!!depletedAge} />

      <footer className="ft">
        Estimation indicative — le taux saisi est un taux nominal annuel,
        capitalisé selon la fréquence choisie. Les montants du graphe et du
        tableau sont en euros courants : l'inflation ne sert qu'à fixer la cible
        du retrait maximum. Hors fiscalité. À valider avec un professionnel
        avant toute décision.
      </footer>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Sous-composants                                                    */
/* ------------------------------------------------------------------ */
/* Barre de résultat fixe en bas d'écran (mobile uniquement).
   Sur téléphone la grille passe en une colonne : les réglages occupent le
   premier écran et le graphique se retrouve deux écrans plus bas. On ne voit
   donc jamais l'effet de ce qu'on règle. Cette barre ramène les deux chiffres
   qui comptent sous les doigts, et sert de raccourci vers les résultats. */
function StickyResult({ pot, revenu, alerte }) {
  // La barre fait l'aller ET le retour : une fois sur les résultats, elle
  // ramène aux réglages. Sinon le tap n'aurait plus aucun effet visible.
  const [surResultats, setSurResultats] = useState(false);

  useEffect(() => {
    const el = document.getElementById("resultats");
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setSurResultats(e.isIntersecting), {
      threshold: 0.02,
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const go = () => {
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth";
    if (surResultats) window.scrollTo({ top: 0, behavior });
    else
      document
        .getElementById("resultats")
        ?.scrollIntoView({ behavior, block: "start" });
  };

  return (
    <button
      className="sticky"
      onClick={go}
      aria-label={surResultats ? "Revenir aux réglages" : "Voir les résultats détaillés"}
    >
      <span className="sticky-i">
        <em>À la retraite</em>
        <b>{eur(pot)}</b>
      </span>
      <span className="sticky-i">
        <em>Revenu / mois</em>
        <b className={alerte ? "ko" : ""}>{eur(revenu)}</b>
      </span>
      <span className="sticky-go" aria-hidden="true">
        {surResultats ? "\u2191" : "\u2193"}
      </span>
    </button>
  );
}

function Stat({ label, value, sub, color }) {
  return (
    <div className="stat">
      <span className="stat-bar" style={{ background: color }} />
      <div className="stat-l">{label}</div>
      <div className="stat-v">{value}</div>
      <div className="stat-s">{sub}</div>
    </div>
  );
}

/* Détail de la simulation : une ligne par année, dépliable en 12 mois. */
function DetailTable({ annees, ouvertes, onToggle, onToggleAll, toutOuvert }) {
  const cols = (r) => (
    <>
      <td>{eur(r.soldeDebut)}</td>
      <td>{r.depots ? `+ ${eur(r.depots)}` : "—"}</td>
      <td className={r.retraits ? "neg" : ""}>
        {r.retraits ? `− ${eur(r.retraits)}` : "—"}
      </td>
      <td className="int">{r.interets ? `+ ${eur(r.interets)}` : "—"}</td>
      <td className="bal">{eur(r.soldeFin)}</td>
    </>
  );

  return (
    <div className="table-card">
      <div className="table-head">
        <h2>Détail de la simulation</h2>
        <button onClick={onToggleAll} disabled={!annees.length}>
          {toutOuvert ? "Tout replier" : "Tout déplier"}
        </button>
      </div>

      <div className="tbl-scroll">
        <table className="tbl">
          <thead>
            <tr>
              <th>Âge</th>
              <th>Solde début</th>
              <th>Dépôts</th>
              <th>Retraits</th>
              <th>Intérêts</th>
              <th>Solde fin</th>
            </tr>
          </thead>
          <tbody>
            {annees.length === 0 && (
              <tr>
                <td className="empty" colSpan={6}>
                  Aucune période à afficher : ajustez l'âge de bascule ou la
                  durée de la retraite.
                </td>
              </tr>
            )}
            {annees.map((y) => {
              const open = ouvertes.has(y.yearIdx);
              return (
                <React.Fragment key={y.yearIdx}>
                  <tr
                    className={`y ${open ? "open" : ""}`}
                    onClick={() => onToggle(y.yearIdx)}
                  >
                    <th scope="row">
                      <span className="caret">{open ? "▾" : "▸"}</span>
                      <i
                        className="dot"
                        style={{
                          background: y.phase === "ret" ? C.gold : C.growth,
                        }}
                      />
                      {Math.round(y.ageFin)} ans
                    </th>
                    {cols(y)}
                  </tr>
                  {open &&
                    y.mois.map((r) => (
                      <tr className="m" key={r.m}>
                        <th scope="row">M{((r.m - 1) % 12) + 1}</th>
                        {cols(r)}
                      </tr>
                    ))}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="hint">
        Une ligne par année, l'âge indiqué étant celui atteint en fin d'année.
        Cliquez une année pour en dérouler les douze mois. Le vert marque la
        phase d'épargne, l'or la retraite.
      </p>
    </div>
  );
}

function ChartTip({ active, payload, label }) {
  if (!active || !payload || !payload.length) return null;
  const cap = payload.find((x) => x.dataKey === "capital")?.value || 0;
  const intr = payload.find((x) => x.dataKey === "interets")?.value || 0;
  return (
    <div className="tip">
      <div className="tip-age">{Math.round(label)} ans</div>
      <div className="tip-val">{eur(cap + intr)}</div>
      <div className="tip-row">
        <span>
          <i style={{ background: C.growth }} /> Capital
        </span>
        <b>{eur(cap)}</b>
      </div>
      <div className="tip-row">
        <span>
          <i style={{ background: C.gold }} /> Intérêts
        </span>
        <b>{eur(intr)}</b>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Styles                                                             */
/* ------------------------------------------------------------------ */
const css = `
@import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;600;700&family=Inter:wght@400;500;600&display=swap');

* { box-sizing: border-box; }
.wrap {
  font-family: 'Inter', system-ui, sans-serif;
  color: ${C.ink};
  background: ${C.paper};
  min-height: 100vh;
  padding: 32px 20px 48px;
  -webkit-font-smoothing: antialiased;
}
.hd { max-width: 1100px; margin: 0 auto 24px; }
.hd-eyebrow {
  font-family: 'Space Grotesk', sans-serif;
  font-size: 12px; letter-spacing: .18em; text-transform: uppercase;
  color: ${C.growth}; font-weight: 600; margin-bottom: 8px;
}
.hd h1 {
  font-family: 'Space Grotesk', sans-serif;
  font-size: clamp(28px, 5vw, 44px); line-height: 1.02;
  margin: 0 0 10px; font-weight: 700; letter-spacing: -.02em;
}
.hd-sub { margin: 0; color: ${C.muted}; max-width: 54ch; font-size: 15px; }

.grid {
  max-width: 1100px; margin: 0 auto;
  display: grid; grid-template-columns: 360px 1fr; gap: 20px;
  align-items: start;
}
@media (max-width: 860px) { .grid { grid-template-columns: 1fr; } }

/* Un enfant de grid vaut par défaut min-width:auto (= min-content). Tout
   contenu non rétrécissable — ici le tableau de détail en white-space:nowrap —
   devient alors un plancher que la piste 1fr ne peut plus franchir, et la page
   déborde horizontalement sur mobile. */
.panel, .results { min-width: 0; }

.panel, .chart-card {
  background: ${C.card}; border: 1px solid ${C.line};
  border-radius: 16px; padding: 22px;
}
.panel { position: sticky; top: 20px; }
@media (max-width: 860px) { .panel { position: static; } }

.phase-tag {
  font-family: 'Space Grotesk', sans-serif;
  font-size: 12px; font-weight: 600; letter-spacing: .04em;
  text-transform: uppercase; display: flex; align-items: center; gap: 8px;
  margin: 0 0 14px;
}
.dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
.sep { height: 1px; background: ${C.line}; margin: 22px 0; }
.sub-l {
  font-size: 12px; font-weight: 600; color: ${C.ink}; margin: 6px 0 8px;
  text-transform: uppercase; letter-spacing: .05em;
}
.group {
  border: 1px solid ${C.line}; border-radius: 12px;
  padding: 14px 14px 12px; margin: 4px 0 16px;
  background: rgba(14, 124, 107, 0.035);
}
.group .sub-l { margin-top: 0; }
.hint { font-size: 12px; color: ${C.muted}; margin: 0; line-height: 1.4; }

.fld { display: block; margin-bottom: 15px; }
.fld-l {
  display: flex; justify-content: space-between; align-items: baseline;
  font-size: 13px; color: ${C.muted}; margin-bottom: 6px; font-weight: 500;
}
.fld-l b { font-family: 'Space Grotesk', sans-serif; color: ${C.ink}; font-size: 14px; }
.fld-box {
  display: flex; align-items: center;
  border: 1px solid ${C.line}; border-radius: 10px;
  background: ${C.paper}; overflow: hidden; transition: border-color .15s;
}
.fld-box:focus-within { border-color: ${C.growth}; }
.fld-box input {
  flex: 1; border: 0; background: transparent; outline: 0;
  padding: 10px 12px; font: 600 15px 'Space Grotesk', sans-serif;
  color: ${C.ink}; font-variant-numeric: tabular-nums; width: 100%;
}
.fld-box em { padding: 0 12px; color: ${C.muted}; font-style: normal; font-size: 13px; }

.rng { -webkit-appearance: none; width: 100%; height: 4px; border-radius: 4px;
  background: ${C.line}; outline: none; }
.rng::-webkit-slider-thumb {
  -webkit-appearance: none; width: 18px; height: 18px; border-radius: 50%;
  background: ${C.growth}; cursor: pointer; border: 3px solid #fff;
  box-shadow: 0 1px 4px rgba(0,0,0,.2);
}
.rng::-moz-range-thumb {
  width: 18px; height: 18px; border-radius: 50%; background: ${C.growth};
  cursor: pointer; border: 3px solid #fff;
}

.seg { display: flex; gap: 6px; }
.seg button {
  flex: 1; border: 1px solid ${C.line}; background: ${C.paper};
  border-radius: 9px; padding: 9px 6px; font-size: 13px; cursor: pointer;
  color: ${C.muted}; font-weight: 500; transition: all .15s;
}
.seg button.on { background: ${C.ink}; color: #fff; border-color: ${C.ink}; }

/* flux */
.flist { }
.flux-hd {
  display: grid; grid-template-columns: 1.3fr .9fr 1fr 28px; gap: 6px;
  font-size: 10px; color: ${C.muted}; margin-bottom: 5px; padding: 0 2px;
  text-transform: uppercase; letter-spacing: .04em;
}
.flux {
  display: grid; grid-template-columns: 1.3fr .9fr 1fr 28px; gap: 6px;
  margin-bottom: 7px;
}
.flux-cell {
  display: flex; align-items: center; border: 1px solid ${C.line};
  border-radius: 8px; background: ${C.card}; overflow: hidden;
  transition: border-color .15s;
}
.flux-cell:focus-within { border-color: ${C.growth}; }
.flux-cell input {
  width: 100%; min-width: 0; border: 0; background: transparent; outline: 0;
  padding: 8px 6px; font: 600 13px 'Space Grotesk', sans-serif;
  color: ${C.ink}; font-variant-numeric: tabular-nums;
}
.flux-cell em {
  padding-right: 7px; color: ${C.muted}; font-style: normal; font-size: 11px;
  white-space: nowrap;
}
.flux select {
  border: 1px solid ${C.line}; border-radius: 8px; background: ${C.card};
  padding: 8px 4px; font-size: 12px; color: ${C.ink}; cursor: pointer;
  min-width: 0;
}
.flux-x {
  border: 1px solid ${C.line}; border-radius: 8px; background: ${C.card};
  color: ${C.muted}; cursor: pointer; font-size: 17px; line-height: 1;
}
.flux-x:hover { color: ${C.danger}; border-color: ${C.danger}; }
.flux-add {
  width: 100%; border: 1px dashed ${C.line}; border-radius: 8px;
  background: transparent; padding: 9px; font-size: 12px; color: ${C.muted};
  cursor: pointer; font-weight: 500; transition: all .15s;
}
.flux-add:hover { color: ${C.growth}; border-color: ${C.growth}; }

/* résultats */
.results { display: flex; flex-direction: column; gap: 20px; }
.synthese {
  background: ${C.ink}; color: #EAF0ED; border-radius: 16px; padding: 20px 22px;
  font-size: 16px; line-height: 1.5;
}
.synthese b { color: #fff; }

.stats { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; }
@media (max-width: 480px) { .stats { grid-template-columns: 1fr; } }
.stat {
  background: ${C.card}; border: 1px solid ${C.line}; border-radius: 14px;
  padding: 16px 16px 14px; position: relative; overflow: hidden;
}
.stat-bar { position: absolute; left: 0; top: 0; bottom: 0; width: 4px; }
.stat-l { font-size: 12px; color: ${C.muted}; margin-bottom: 6px; }
.stat-v {
  font-family: 'Space Grotesk', sans-serif; font-size: 21px; font-weight: 700;
  letter-spacing: -.01em; font-variant-numeric: tabular-nums;
  line-height: 1.15; word-break: break-word;
}
.stat-s { font-size: 12px; color: ${C.muted}; margin-top: 2px; }

.chart-head {
  display: flex; gap: 18px; margin-bottom: 8px; font-size: 12px; color: ${C.muted};
}
.chart-head span { display: flex; align-items: center; gap: 6px; }
.chart-head i { width: 10px; height: 10px; border-radius: 3px; }

.tip {
  background: ${C.ink}; color: #fff; border-radius: 10px; padding: 10px 12px;
  font-family: 'Space Grotesk', sans-serif; box-shadow: 0 6px 20px rgba(0,0,0,.18);
}
.tip-age { font-size: 11px; opacity: .7; }
.tip-val { font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; }
.tip-row {
  display: flex; justify-content: space-between; align-items: center;
  gap: 16px; font-size: 12px; margin-top: 4px;
}
.tip-row span { display: flex; align-items: center; gap: 6px; opacity: .85; }
.tip-row i { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
.tip-row b { font-variant-numeric: tabular-nums; }

/* retrait max */
.maxbtn {
  width: 100%; margin: 14px 0 8px; padding: 10px;
  border: 1px solid ${C.gold}; border-radius: 9px;
  background: rgba(192, 135, 43, .09); color: ${C.gold};
  font-size: 13px; font-weight: 600; cursor: pointer; transition: all .15s;
}
.maxbtn:hover:not(:disabled) { background: ${C.gold}; color: #fff; }
.maxbtn:disabled { opacity: .45; cursor: not-allowed; }
.flag { font-size: 12px; line-height: 1.4; margin: 8px 0 0; font-weight: 500; }
.flag.ok { color: ${C.growth}; }
.flag.ko { color: ${C.danger}; }

/* tableau de détail */
.table-card {
  background: ${C.card}; border: 1px solid ${C.line};
  border-radius: 16px; padding: 22px;
}
.table-head {
  display: flex; justify-content: space-between; align-items: baseline;
  gap: 12px; margin-bottom: 12px;
}
.table-head h2 {
  font-family: 'Space Grotesk', sans-serif; font-size: 16px;
  font-weight: 600; margin: 0; letter-spacing: -.01em;
}
.table-head button {
  border: 1px solid ${C.line}; background: ${C.paper}; border-radius: 8px;
  padding: 6px 10px; font-size: 12px; color: ${C.muted}; cursor: pointer;
  white-space: nowrap; transition: all .15s;
}
.table-head button:hover:not(:disabled) { color: ${C.ink}; border-color: ${C.ink}; }
.table-head button:disabled { opacity: .45; cursor: not-allowed; }

.tbl-scroll {
  max-height: 440px; overflow: auto;
  border: 1px solid ${C.line}; border-radius: 12px;
}
.tbl {
  width: 100%; border-collapse: collapse; font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.tbl thead th {
  position: sticky; top: 0; z-index: 1; background: ${C.paper};
  padding: 9px 12px; text-align: right; white-space: nowrap;
  font-size: 10px; font-weight: 600; letter-spacing: .05em;
  text-transform: uppercase; color: ${C.muted};
  border-bottom: 1px solid ${C.line};
}
.tbl thead th:first-child { text-align: left; }
.tbl td, .tbl tbody th {
  padding: 8px 12px; text-align: right; white-space: nowrap;
  border-bottom: 1px solid ${C.line};
}
.tbl tbody th {
  text-align: left; font-weight: 600;
  font-family: 'Space Grotesk', sans-serif;
}
.tbl tr:last-child td, .tbl tr:last-child th { border-bottom: 0; }
.tbl tr.y { cursor: pointer; }
.tbl tr.y:hover td, .tbl tr.y:hover th { background: rgba(14, 124, 107, .05); }
.tbl tr.y.open td, .tbl tr.y.open th { background: rgba(14, 124, 107, .08); }
.tbl tr.m td, .tbl tr.m th {
  background: ${C.paper}; color: ${C.muted}; font-size: 12px;
}
.tbl tr.m th { padding-left: 34px; font-weight: 500; }
.tbl .caret { display: inline-block; width: 14px; color: ${C.muted}; }
.tbl .dot { margin-right: 7px; vertical-align: middle; }
.tbl .neg { color: ${C.danger}; }
.tbl .int { color: ${C.growth}; }
.tbl .bal { font-weight: 600; }
.tbl .empty {
  text-align: center; color: ${C.muted}; padding: 26px 12px; white-space: normal;
}
.table-card .hint { margin-top: 10px; }

.ft {
  max-width: 1100px; margin: 28px auto 0; font-size: 12px; color: ${C.muted};
  line-height: 1.5;
}

/* ================================================================== */
/*  iOS / mobile                                                       */
/*  Bloc autonome : peut être copié tel quel dans une autre version.   */
/* ================================================================== */

html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: ${C.paper}; overscroll-behavior-y: contain; }

/* Retour tactile discret, pas de menu-loupe à l'appui long sur les
   contrôles, et suppression du délai de 300 ms sur le tap. */
button, select, .rng, .seg button {
  -webkit-tap-highlight-color: rgba(14, 124, 107, .14);
  -webkit-user-select: none; user-select: none;
  touch-action: manipulation;
}

/* Zones sûres : encoche, Dynamic Island, indicateur d'accueil.
   Nécessite viewport-fit=cover dans index.html. */
.wrap {
  padding-left: max(20px, env(safe-area-inset-left));
  padding-right: max(20px, env(safe-area-inset-right));
  padding-top: max(32px, env(safe-area-inset-top));
}

@media (max-width: 860px) {
  /* --- Zoom automatique de Safari ---------------------------------
     iOS zoome sur tout champ dont la police est < 16 px, et ne dézoome
     jamais ensuite. C'est la première cause d'inconfort à la saisie.
     16 px est le seuil exact : ne pas descendre en dessous. */
  .fld-box input, .flux-cell input, .flux select { font-size: 16px; }

  /* --- Cibles tactiles : 44 px minimum (Apple HIG / WCAG 2.5.5) ----
     align-items: stretch est indispensable : sans lui les conteneurs
     grandissent mais l'input reste petit, et c'est l'input qui reçoit
     le tap. La cible réelle resterait sous le seuil. */
  .fld-box { min-height: 48px; align-items: stretch; }
  .fld-box input { padding: 12px 14px; min-height: 46px; }
  .fld-box em { display: flex; align-items: center; }
  .flux-cell { min-height: 46px; align-items: stretch; }
  .flux-cell input { min-height: 44px; }
  .flux-cell em { display: flex; align-items: center; }
  .flux select { min-height: 46px; }
  .flux-x { min-height: 46px; min-width: 46px; font-size: 22px; }
  .flux-add, .seg button { min-height: 46px; font-size: 14px; }
  .maxbtn { min-height: 46px; font-size: 14px; }
  .table-head button { min-height: 44px; padding: 6px 14px; font-size: 13px; }

  /* Les lignes d'année du tableau sont cliquables (dépliage). On leur donne
     une hauteur de tap correcte sans faire exploser la longueur du tableau. */
  .tbl tr.y td, .tbl tr.y th { padding-top: 12px; padding-bottom: 12px; }

  /* Le curseur faisait 4 px de haut pour un pouce de 18 px : la cible la
     plus difficile de l'app, alors que c'est le réglage principal. On
     élargit la zone tactile à 44 px sans épaissir le trait visible. */
  .rng {
    /* content-box est requis : la règle globale * { box-sizing: border-box }
       ferait rentrer le padding DANS les 8 px, et la cible retomberait à
       36 px. Ici 8 + 18 + 18 = 44 px de zone tactile pour un trait de 8 px. */
    box-sizing: content-box;
    height: 8px; padding: 18px 0;
    background-clip: content-box;
    touch-action: pan-y;
  }
  .rng::-webkit-slider-thumb { width: 28px; height: 28px; border-width: 4px; }
  .rng::-moz-range-thumb { width: 28px; height: 28px; border-width: 4px; }

  /* Place pour la barre collante */
  .wrap { padding-bottom: calc(104px + env(safe-area-inset-bottom)); }
  #resultats { scroll-margin-top: 12px; }
}

/* --- Lignes de flux : 4 colonnes ne tiennent pas sous 520 px -------
   On passe chaque ligne en deux rangées. Les suffixes (€, %/an) et le
   select se libellent eux-mêmes : la rangée d'en-tête devient inutile. */
@media (max-width: 520px) {
  .flux-hd { display: none; }
  .flux {
    grid-template-columns: 1fr 1fr auto;
    gap: 8px;
    margin-bottom: 10px;
  }
  /* rangée 1 : montant | fréquence | supprimer
     rangée 2 : augmentation sur toute la largeur */
  .flux > :nth-child(1) { grid-area: 1 / 1 / 2 / 2; }
  .flux > :nth-child(2) { grid-area: 1 / 2 / 2 / 3; }
  .flux > :nth-child(3) { grid-area: 2 / 1 / 3 / 4; }
  .flux > :nth-child(4) { grid-area: 1 / 3 / 2 / 4; }
  .flux > :nth-child(3)::before {
    content: "Augmentation";
    /* flex + center : sans ça le libellé se colle en haut de la cellule
       étirée, alors que la valeur reste centrée. */
    display: flex; align-items: center;
    padding-left: 10px; font-size: 12px; color: ${C.muted};
    white-space: nowrap;
  }
  .flux:not(:last-of-type) {
    padding-bottom: 10px;
    border-bottom: 1px dashed ${C.line};
  }
  .flux-cell input { min-width: 2.5em; }
}


/* --- Barre de résultat collante ----------------------------------- */
.sticky { display: none; }

@media (max-width: 860px) {
  .sticky {
    position: fixed; left: 0; right: 0; bottom: 0; z-index: 50;
    display: flex; align-items: center; gap: 14px;
    width: 100%; border: 0; text-align: left; cursor: pointer;
    font-family: inherit;
    background: ${C.ink}; color: #EAF0ED;
    box-shadow: 0 -6px 24px rgba(0, 0, 0, .22);
    padding:
      11px
      max(16px, env(safe-area-inset-right))
      calc(11px + env(safe-area-inset-bottom))
      max(16px, env(safe-area-inset-left));
  }
  .sticky-i { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
  .sticky-i em {
    font-style: normal; font-size: 11px; opacity: .68;
    letter-spacing: .04em; text-transform: uppercase;
  }
  .sticky-i b {
    font-family: 'Space Grotesk', sans-serif; font-size: 17px; font-weight: 700;
    font-variant-numeric: tabular-nums; white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis;
  }
  .sticky-i b.ko { color: #F0A58C; }
  .sticky-go {
    flex: 0 0 auto; width: 34px; height: 34px; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    background: rgba(255, 255, 255, .12); font-size: 15px;
  }
}

@media (prefers-reduced-motion: reduce) {
  * { animation: none !important; transition: none !important; }
}
`;
