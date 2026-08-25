import React, { useState, useMemo, useEffect } from "react";
import {
  AGE_FIN_SANS_RETRAITE,
  MAX_TAUX_RETRAIT,
  groupYears,
  runSim,
  solveEquilibre,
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

// « ×4,9 » se lit mieux que « 494 % » pour un rapport de cette taille.
const mult = (n) =>
  `×${(Math.round(n * 10) / 10).toString().replace(".", ",")}`;

const ANNEE_COURANTE = new Date().getFullYear();

/* ------------------------------------------------------------------ */
/*  Rendements de référence                                            */
/* ------------------------------------------------------------------ */
/* Tous NOMINAUX (avant inflation), dividendes réinvestis. L'inflation est
   traitée à part, comme un point de vue sur les montants — la retrancher ici
   la compterait deux fois.

   Chaque valeur porte sa source dans l'infobulle. Les indices actions sont des
   moyennes séculaires ; les profils défensifs n'ont pas d'équivalent aussi
   ancien, on s'appuie donc sur ce que les produits servent réellement. */

// Phase d'accumulation : indices actions larges, moyennes de très long terme.
const PRESETS_ACC = [
  { id: "sp500", label: "S&P 500", taux: 10, aide: "≈ 10 %/an sur près d'un siècle" },
  { id: "world", label: "World", taux: 8, aide: "MSCI World, ≈ 7 à 9 %/an" },
  { id: "cac", label: "CAC 40", taux: 9, aide: "CAC 40 GR, ≈ 8,96 %/an depuis 1987" },
];

// Phase de retraite : les deux véhicules par lesquels on réduit le risque une
// fois la rente entamée. On accepte moins de rendement contre moins de à-coups.
const PRESETS_RET = [
  {
    id: "fonds-euros",
    label: "Fonds €",
    taux: 2.6,
    aide: "Fonds euros en assurance-vie, capital garanti — 2,5 % servis en 2024, 2,63 % en 2025 (moyenne du marché français)",
  },
  {
    id: "prudent",
    label: "Prudent",
    taux: 4,
    aide: "Profil prudent (au plus 35 % d'actions, définition Morningstar « EUR Cautious Allocation ») — ordre de 4 %/an observé en gestion pilotée sur 2021-2025",
  },
];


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

function RateField({ label, value, onChange, max = 15, presets, extra }) {
  return (
    <div className="fld">
      <span className="fld-l">
        {label}
        <b>{pct(value)} %</b>
      </span>
      {(presets || extra) && (
        <div className="presets">
          {presets && (
            <div className="preset-row">
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  title={p.aide}
                  className={Math.abs(value - p.taux) < 0.05 ? "on" : ""}
                  onClick={() => onChange(p.taux)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          )}
          {extra}
        </div>
      )}
      <input
        className="rng"
        type="range"
        min={0}
        max={max}
        step={0.1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

/* Interrupteur compact, utilisé pour l'inflation et la phase 2. */
function Toggle({ on, onChange, children, title }) {
  return (
    <button
      type="button"
      className={`tgl ${on ? "on" : ""}`}
      onClick={() => onChange(!on)}
      aria-pressed={on}
      title={title}
    >
      <span className="tgl-dot" />
      {children}
    </button>
  );
}

/* Bloc repliable — sert à sortir les réglages de second rang du flux
   principal sans les cacher tout à fait. */
function Avance({ ouvert, onToggle, children }) {
  return (
    <div className={`adv ${ouvert ? "open" : ""}`}>
      <button type="button" className="adv-h" onClick={onToggle} aria-expanded={ouvert}>
        <span className="adv-c" aria-hidden="true">{ouvert ? "\u25be" : "\u25b8"}</span>
        Avancé
      </button>
      {ouvert && <div className="adv-b">{children}</div>}
    </div>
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
  // 25 ans : une bascule à 62 ans mène alors à 87 ans.
  const [dureeRetraite, setDureeRetraite] = useState(25);
  const [modeRetrait, setModeRetrait] = useState("pct"); // pct | euro
  const [tauxRetrait, setTauxRetrait] = useState(4);
  const [retraitsP2, setRetraitsP2] = useState([
    { id: uid(), montant: 2000, freq: "an", augmentation: 0 },
  ]);
  // L'inflation n'est pas une phase : c'est un point de vue sur les montants,
  // actif sur TOUTE la timeline, accumulation comprise. Activée par défaut.
  const [inflationActive, setInflationActive] = useState(true);
  const [inflation, setInflation] = useState(2);

  // La phase 2 est facultative : sans elle, l'épargne court jusqu'à 90 ans.
  const [phase2, setPhase2] = useState(true);

  // Années dépliées dans le tableau de détail (index d'année)
  const [ouvertes, setOuvertes] = useState(() => new Set());
  // Réglages de second rang, repliés par défaut
  const [avanceOuvert, setAvanceOuvert] = useState(false);
  // Tiroir de réglages sur mobile
  const [menuOuvert, setMenuOuvert] = useState(false);
  // Lire le graphe en euros d'aujourd'hui plutôt qu'en euros courants
  const [vueReelle, setVueReelle] = useState(false);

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
      phase2,
      inflation: inflationActive ? inflation : 0,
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
      phase2,
      inflationActive,
      inflation,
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
  const infl = inflationActive ? inflation : 0;

  // Retrait d'équilibre : celui qui laisse le capital exactement là où il
  // était à la bascule. La courbe devient horizontale — on ne consomme que
  // ce que le rendement produit.
  const equilibre = useMemo(() => solveEquilibre(params), [params]);

  const appliquerEquilibre = () => {
    if (!equilibre.ok) return;
    if (modeRetrait === "pct") setTauxRetrait(equilibre.taux);
    else setRetraitsP2(equilibre.montants);
    // L'équilibre est réel : la courbe n'est plate qu'en euros d'aujourd'hui.
    // On bascule le graphe dessus, sinon le bouton semble ne pas tenir sa
    // promesse — en euros courants le capital monte au rythme de l'inflation.
    if (infl > 0) setVueReelle(true);
  };

  // L'équilibre se juge en POUVOIR D'ACHAT : on compare le solde final et le
  // capital de bascule, tous deux ramenés en euros d'aujourd'hui.
  const ecartFin = sim.finalBalanceR - sim.potR;
  const stable =
    !depletedAge && phase2 && Math.abs(ecartFin) / Math.max(sim.potR, 1) < 0.02;

  const equilibreLabel = !equilibre.ok
    ? null
    : modeRetrait === "pct"
      ? `${pct(equilibre.taux)} %/an`
      : `${eur(equilibre.retraitAn1)}/an`;

  const equilibreAide = !equilibre.ok ? (
    equilibre.reason === "nophase2" ? (
      "Activez la phase retraite pour régler un retrait."
    ) : equilibre.reason === "nobase" ? (
      "Ajoutez d'abord un retrait : le bouton met vos montants à l'échelle, il n'en invente pas."
    ) : equilibre.reason === "impossible" ? (
      <>
        Hors d'atteinte : même sans retirer un euro, un rendement de{" "}
        {pct(tauxRendRetraite)} % ne rattrape pas {pct(infl)} % d'inflation. Le
        pouvoir d'achat baisse quoi qu'il arrive.
      </>
    ) : (
      "Aucun capital à la bascule : rien à régler."
    )
  ) : (
    <>
      Fixe le retrait à <b>{equilibreLabel}</b> : le capital garde le même
      pouvoir d'achat du début à la fin de la retraite
      {infl > 0 && <>, malgré {pct(infl)} % d'inflation par an</>}.
      {modeRetrait === "euro" && equilibre.indexe && (
        <>
          {" "}
          Les montants sont indexés sur l'inflation : un montant fixe en euros
          perdrait de la valeur chaque année, et le capital creuserait en milieu
          de retraite.
        </>
      )}
    </>
  );

  // Année civile atteinte à un âge donné — un montant en 2072 parle plus
  // qu'un montant « à 87 ans ».
  const annee = (a) => ANNEE_COURANTE + Math.round(a - age);

  // Formule le retrait selon le mode choisi, sans jamais parler de « % »
  // quand l'utilisateur raisonne en euros, et inversement.
  const retraitPhrase =
    modeRetrait === "pct" ? (
      <>
        retirant <b>{pct(tauxRetrait)} %</b> du solde chaque année
      </>
    ) : revenuVariable ? (
      <>
        retirant <b>{eur(revenuDebut * 12)}</b> la première année, puis des
        montants indexés
      </>
    ) : (
      <>
        retirant <b>{eur(revenuDebut * 12)}</b> par an
      </>
    );

  const netInfl = (v) =>
    infl > 0 ? <> (soit <b>{eur(v)}</b> net d'inflation)</> : null;

  const synthese = !phase2 ? (
    <>
      <p className="sy-l">
        Votre capital final sera de <b>{eur(finalBalance)}</b>, dont{" "}
        <b>{eur(totalInterest)}</b> d'intérêts — soit{" "}
        <b>{mult(totalInterest / Math.max(totalContrib, 1))}</b> ce que vous avez
        versé.
      </p>
      {infl > 0 && (
        <p className="sy-l sy-note">
          En pouvoir d'achat, ces {eur(finalBalance)} de {annee(sim.dureeMaxAge)}{" "}
          équivaudront à <b>{eur(sim.finalBalanceR)}</b> d'aujourd'hui, après{" "}
          {pct(infl)} % d'inflation par an.
        </p>
      )}
    </>
  ) : (
    <>
      <p className="sy-l">
        En prenant votre retraite à <b>{ageRetraite} ans</b>, en{" "}
        {annee(ageRetraite)}, vous partirez avec <b>{eur(pot)}</b>
        {netInfl(sim.potR)}.
      </p>

      {/* Le verdict se juge en pouvoir d'achat : comparer un montant de
          départ et un montant 25 ans plus tard en euros courants n'a pas
          de sens. */}
      {depletedAge ? (
        <p className="sy-l sy-ko">
          Mais en {retraitPhrase}, vous prenez plus que ce que le capital rapporte :
          il <b>s'épuisera vers {Math.floor(depletedAge)} ans</b>, en{" "}
          {annee(depletedAge)}, soit {Math.round(sim.dureeMaxAge - depletedAge)}{" "}
          ans avant la fin prévue. Il faudra réduire les retraits, ou partir plus
          tard.
        </p>
      ) : stable ? (
        <p className="sy-l sy-ok">
          En {retraitPhrase}, vous ne consommez que ce que le capital rapporte
          {infl > 0 && " au-delà de l'inflation"} : il gardera{" "}
          <b>exactement sa valeur</b> du premier au dernier jour. C'est le point
          d'équilibre.
        </p>
      ) : ecartFin > 0 ? (
        <p className="sy-l sy-ok">
          En {retraitPhrase}, vous prenez moins que ce que le capital rapporte :
          il continuera de <b>s'enrichir</b>, de <b>{eur(ecartFin)}</b> de
          pouvoir d'achat sur toute la retraite.
        </p>
      ) : (
        <p className="sy-l">
          En {retraitPhrase}, votre capital <b>s'érodera petit à petit</b> : vous
          perdrez <b>{eur(-ecartFin)}</b> de pouvoir d'achat sur la retraite,
          sans toutefois tout perdre.
        </p>
      )}

      {!depletedAge && (
        <p className="sy-l">
          En fin de simulation, à <b>{sim.dureeMaxAge} ans</b> en{" "}
          {annee(sim.dureeMaxAge)}, il restera <b>{eur(finalBalance)}</b>
          {netInfl(sim.finalBalanceR)}.
        </p>
      )}

      {infl > 0 && !depletedAge && (
        <p className="sy-l sy-note">
          Votre train de vie : en euros d'aujourd'hui, vos retraits valent{" "}
          <b>{eur(sim.revenuDebutR)}</b> par mois au début
          {Math.abs(sim.revenuFinR - sim.revenuDebutR) >= 1 && (
            <>
              {" "}
              et <b>{eur(sim.revenuFinR)}</b> à la fin
            </>
          )}
          .{" "}
          {Math.abs(sim.revenuFinR - sim.revenuDebutR) <
          Math.max(sim.revenuDebutR, 1) * 0.03
            ? "Vos retraits montent en euros, mais juste assez pour compenser l'inflation : votre train de vie ne bouge pas."
            : sim.revenuFinR < sim.revenuDebutR
              ? "Vos retraits perdent du terrain sur l'inflation : votre train de vie se réduira avec le temps."
              : "Vos retraits gagnent du terrain sur l'inflation : votre train de vie s'améliorera avec le temps."}
        </p>
      )}

      {equilibre.ok && !stable && (
        <p className="sy-l sy-note">
          Pour que le capital garde exactement sa valeur jusqu'au bout, il
          faudrait retirer <b>{equilibreLabel}</b> — c'est ce que règle le bouton
          « retrait d'équilibre ».
        </p>
      )}
    </>
  );

  // Les quatre chiffres clés, décrits une seule fois : les tuiles du desktop
  // et le bandeau mobile rendent la même liste.
  const tuiles = [
    {
      k: "capital",
      color: depletedAge ? C.danger : C.growth,
      label: phase2 ? "Capital · début → fin" : "Capital final",
      value: phase2 ? `${eur(pot)} → ${eur(finalBalance)}` : eur(finalBalance),
      debut: phase2 ? eurShort(pot) : null,
      fin: eurShort(finalBalance),
      sub: depletedAge
        ? `${ageRetraite} ans → épuisé à ${Math.floor(depletedAge)} ans`
        : `${phase2 ? ageRetraite : age} ans → ${sim.dureeMaxAge} ans`,
    },
    {
      k: "retraits",
      color: C.gold,
      label: "Retraits · par mois",
      value: revenuVariable
        ? `${eur(revenuDebut)} → ${eur(revenuFin)}`
        : eur(revenuDebut),
      debut: revenuVariable ? eur(revenuDebut) : null,
      fin: eur(revenuVariable ? revenuFin : revenuDebut),
      sub: revenuVariable ? "début → fin de retraite" : "moyenne mensuelle",
    },
    {
      k: "verse",
      color: C.ink,
      label: "Total versé",
      value: eur(totalContrib),
      debut: null,
      fin: eurShort(totalContrib),
      sub: "capital + dépôts − retraits",
    },
    {
      k: "interets",
      color: C.growth,
      label: "Intérêts générés",
      value: eur(totalInterest),
      debut: null,
      fin: eurShort(totalInterest),
      sub: `soit ${Math.round((totalInterest / Math.max(totalContrib, 1)) * 100)} % du versé`,
    },
  ];

  // Le graphe lit soit les séries nominales, soit leurs équivalents déflatés.
  const kCap = vueReelle ? "capitalR" : "capital";
  const kInt = vueReelle ? "interetsR" : "interets";
  const kRet = vueReelle ? "retraitAnR" : "retraitAn";
  const vueReelleDispo = infl > 0;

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

      {menuOuvert && (
        <div className="scrim" onClick={() => setMenuOuvert(false)} aria-hidden="true" />
      )}

      <div className="grid">
        {/* -------- Réglages -------- */}
        <div className={`settings ${menuOuvert ? "open" : ""}`} id="reglages">
          <div className="drawer-hd">
            <span>Réglages</span>
            <button onClick={() => setMenuOuvert(false)} aria-label="Fermer les réglages">
              &#10005;
            </button>
          </div>
          {/* ---- Phase 1 : épargne ---- */}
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

            <RateField
              label="Rendement annuel"
              value={tauxEpargne}
              onChange={setTauxEpargne}
              max={26}
              presets={PRESETS_ACC}
            />

            <Avance
              ouvert={avanceOuvert}
              onToggle={() => setAvanceOuvert((v) => !v)}
            >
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

              <div className="group">
                <div className="sub-l">Retraits pendant l'épargne</div>
                <FluxList
                  items={retraitsP1}
                  setItems={setRetraitsP1}
                  addLabel="Ajouter un retrait"
                />
              </div>
            </Avance>
          </section>

          {/* ---- Phase 2 : retraite ---- */}
          <section className={`panel ${phase2 ? "" : "off"}`}>
            <div className="phase-tag" style={{ color: C.gold }}>
              <span className="dot" style={{ background: C.gold }} /> Phase 2 —
              Palier retraite
              <Toggle
                on={phase2}
                onChange={setPhase2}
                title="Sans phase 2, l'épargne court jusqu'à 90 ans"
              >
                {phase2 ? "Activée" : "Désactivée"}
              </Toggle>
            </div>

            {!phase2 ? (
              <p className="hint">
                L'épargne court jusqu'à {AGE_FIN_SANS_RETRAITE} ans. Le palier
                reste marqué à {ageBascule} ans sur le graphe, sans déclencher
                de retrait.
              </p>
            ) : (
              <>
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
                  presets={PRESETS_RET}
                />
                <Field
                  label="Durée de la retraite"
                  value={dureeRetraite}
                  onChange={setDureeRetraite}
                  suffix="ans"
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
                    <RateField
                      label="Retrait annuel"
                      value={tauxRetrait}
                      onChange={setTauxRetrait}
                      max={MAX_TAUX_RETRAIT}
                    />
                  ) : (
                    <FluxList
                      items={retraitsP2}
                      setItems={setRetraitsP2}
                      addLabel="Ajouter un retrait"
                    />
                  )}

                  <button
                    className="maxbtn"
                    onClick={appliquerEquilibre}
                    disabled={!equilibre.ok}
                  >
                    Régler au retrait d'équilibre
                  </button>
                  <p className="hint">{equilibreAide}</p>
                </div>
              </>
            )}
          </section>

          {/* ---- Inflation : transversale aux deux phases ---- */}
          <section className="panel">
            <div className="phase-tag" style={{ color: C.muted }}>
              <span className="dot" style={{ background: C.muted }} /> Inflation
              <Toggle on={inflationActive} onChange={setInflationActive}>
                {inflationActive ? "Prise en compte" : "Ignorée"}
              </Toggle>
            </div>
            {inflationActive ? (
              <>
                <RateField
                  label="Inflation annuelle"
                  value={inflation}
                  onChange={setInflation}
                  max={10}
                />
                <p className="hint">
                  L'inflation n'est pas une phase : elle court sur toute la
                  durée, épargne comprise. Elle ne change aucun montant simulé —
                  elle dit ce qu'ils vaudront réellement. Utilisez « euros
                  d'aujourd'hui » sur le graphe pour la voir à l'œuvre.
                </p>
              </>
            ) : (
              <p className="hint">
                Tous les montants sont lus en euros courants, sans correction du
                pouvoir d'achat.
              </p>
            )}
          </section>
        </div>

        {/* -------- Résultats -------- */}
        <section className="results" id="resultats">
          <div className="synthese">{synthese}</div>

          <div className="stats">
            {tuiles.map((t) => (
              <Stat key={t.k} color={t.color} label={t.label} value={t.value} sub={t.sub} />
            ))}
          </div>

          <div className="chart-card">
            <div className="chart-head">
              <span>
                <i style={{ background: C.growth }} /> Capital investi
              </span>
              <span>
                <i style={{ background: C.gold }} /> Intérêts composés
              </span>
              {vueReelleDispo && (
                <Toggle
                  on={vueReelle}
                  onChange={setVueReelle}
                  title={`Déflate tous les montants de ${pct(infl)} % par an`}
                >
                  euros d'aujourd'hui
                </Toggle>
              )}
              {depletedAge && (
                <span>
                  <i style={{ background: C.danger }} /> Épuisement
                </span>
              )}
            </div>
            <div className="chart-box">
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
                    dataKey={kCap}
                    name="Capital investi"
                    stackId="a"
                    stroke={C.growth}
                    strokeWidth={2}
                    fill="url(#gCap)"
                    dot={false}
                  />
                  <Area
                    type="monotone"
                    dataKey={kInt}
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

          {sim.totalRetraits > 0 && (
            <div className="chart-card">
              <div className="chart-head">
                <span>
                  <i style={{ background: C.gold }} /> Retiré
                </span>
                {infl > 0 && (
                  <span>
                    <i className="dash" style={{ background: C.growth }} /> En
                    euros d'aujourd'hui
                  </span>
                )}
              </div>
              <div className="chart-box chart-box-sm">
                <ResponsiveContainer>
                  <AreaChart
                    data={points.filter((p) => p.retraitAn > 0)}
                    margin={{ top: 8, right: 12, left: 4, bottom: 0 }}
                  >
                    <defs>
                      <linearGradient id="gRet" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={C.gold} stopOpacity={0.5} />
                        <stop offset="100%" stopColor={C.gold} stopOpacity={0.1} />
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
                    />
                    <YAxis
                      tickFormatter={eurShort}
                      tick={{ fill: C.muted, fontSize: 12 }}
                      tickLine={false}
                      axisLine={false}
                      width={54}
                    />
                    <Tooltip content={<RetraitTip infl={infl} />} />
                    {/* Deux courbes plutôt qu'une bascule : l'écart entre le
                        montant retiré et sa valeur réelle EST l'inflation.
                        Le montrer vaut mieux que le faire deviner. */}
                    <Area
                      type="monotone"
                      dataKey="retraitAn"
                      name="Retiré"
                      stroke={C.gold}
                      strokeWidth={2}
                      fill="url(#gRet)"
                      dot={false}
                    />
                    {infl > 0 && (
                      <Area
                        type="monotone"
                        dataKey="retraitAnR"
                        name="En euros d'aujourd'hui"
                        stroke={C.growth}
                        strokeWidth={2}
                        strokeDasharray="5 4"
                        fill="none"
                        dot={false}
                      />
                    )}
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              <p className="hint">
                Total retiré sur la simulation : <b>{eur(sim.totalRetraits)}</b>.
                {infl > 0 &&
                  " L'écart entre les deux courbes est l'inflation : à montant égal, un retrait achète moins chaque année."}
              </p>
            </div>
          )}

          <DetailTable
            annees={annees}
            ouvertes={ouvertes}
            onToggle={basculerAnnee}
            onToggleAll={basculerTout}
            toutOuvert={toutOuvert}
          />
        </section>
      </div>

      <StickyResult tuiles={tuiles} onReglages={() => setMenuOuvert(true)} />

      <footer className="ft">
        Estimation indicative — les taux saisis sont nominaux et annuels,
        capitalisés selon la fréquence choisie. Les rendements de référence sont
        des moyennes de très long terme pour les indices actions, et le
        rendement réellement servi par les produits pour les profils défensifs
        — jamais une promesse. Survolez un bouton pour voir sa source. Le tableau est en
        euros courants ; le graphe se lit au choix en euros courants ou en euros
        d'aujourd'hui. Hors fiscalité. À valider avec un professionnel avant
        toute décision.
      </footer>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Sous-composants                                                    */
/* ------------------------------------------------------------------ */
/* Barre de résultat fixe en bas d'écran (mobile uniquement).
   Sur téléphone la grille passe en une colonne : les réglages occuperaient le
   premier écran et le graphe se trouverait deux écrans plus bas. On ne verrait
   jamais l'effet de ce qu'on règle. Le bandeau porte donc les quatre chiffres
   clés — les tuiles sont masquées à côté, elles feraient doublon — et ouvre les
   réglages dans un tiroir plein écran. */
function StickyResult({ tuiles, onReglages }) {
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
      document.getElementById("resultats")?.scrollIntoView({ behavior, block: "start" });
  };

  return (
    <div className="sticky">
      <button
        className="sticky-vals"
        onClick={go}
        aria-label={surResultats ? "Revenir en haut" : "Voir les résultats détaillés"}
      >
        {tuiles.map((t) => (
          <span className="sv" key={t.k}>
            <em>{t.label}</em>
            <b style={{ color: t.color === C.ink ? undefined : t.color }}>
              {t.debut ? (
                <>
                  {t.debut}
                  <i>→</i>
                  {t.fin}
                </>
              ) : (
                t.fin
              )}
            </b>
          </span>
        ))}
      </button>
      <button className="sticky-cfg" onClick={onReglages} aria-label="Ouvrir les réglages">
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          <path
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            d="M4 7h10M18 7h2M4 17h4M12 17h8M16 4v6M8 14v6"
          />
        </svg>
      </button>
    </div>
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

function RetraitTip({ active, payload, label, infl }) {
  if (!active || !payload || !payload.length) return null;
  const an = payload.find((x) => x.dataKey === "retraitAn")?.value || 0;
  const anR = payload.find((x) => x.dataKey === "retraitAnR")?.value;
  return (
    <div className="tip">
      <div className="tip-age">{Math.round(label)} ans</div>
      <div className="tip-val">{eur(an)}</div>
      <div className="tip-row">
        <span>soit par mois</span>
        <b>{eur(an / 12)}</b>
      </div>
      {infl > 0 && anR != null && (
        <div className="tip-row">
          <span>
            <i style={{ background: C.growth }} /> d'aujourd'hui
          </span>
          <b>{eur(anR)}</b>
        </div>
      )}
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
  display: grid; grid-template-columns: 400px 1fr; gap: 20px;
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
  font-size: 13px; font-weight: 600; color: ${C.ink}; margin: 6px 0 8px;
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
.fld-l b { font-family: 'Space Grotesk', sans-serif; color: ${C.ink}; font-size: 15px; }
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
.chart-head i.dash { height: 3px; border-radius: 2px; }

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
/*  Réglages : trois encarts distincts                                 */
/* ================================================================== */
.settings { display: flex; flex-direction: column; gap: 16px; }
.panel.off { opacity: .72; }

.phase-tag .tgl { margin-left: auto; }

/* Boutons de rendement de référence (indices, produits défensifs) */
.presets { margin: 0 0 10px; }
.preset-row { display: flex; gap: 6px; flex-wrap: wrap; }
.preset-row button {
  flex: 1 1 auto; border: 1px solid ${C.line}; background: ${C.card};
  border-radius: 8px; padding: 7px 10px; font-size: 12.5px; font-weight: 600;
  color: ${C.muted}; cursor: pointer; transition: all .15s; white-space: nowrap;
}
.preset-row button:hover { color: ${C.ink}; border-color: ${C.ink}; }
.preset-row button.on {
  background: ${C.growth}; border-color: ${C.growth}; color: #fff;
}

/* Interrupteur compact */
.tgl {
  display: inline-flex; align-items: center; gap: 7px;
  border: 1px solid ${C.line}; background: ${C.card}; border-radius: 999px;
  padding: 5px 11px 5px 8px; font-size: 12px; font-weight: 600;
  color: ${C.muted}; cursor: pointer; transition: all .15s;
  font-family: inherit; letter-spacing: 0; text-transform: none;
}
.tgl-dot {
  width: 9px; height: 9px; border-radius: 50%;
  background: ${C.line}; transition: background .15s;
}
.tgl.on { color: ${C.growth}; border-color: ${C.growth}; }
.tgl.on .tgl-dot { background: ${C.growth}; }

/* Bloc « Avancé » */
.adv { border-top: 1px solid ${C.line}; margin-top: 4px; padding-top: 10px; }
.adv-h {
  display: flex; align-items: center; gap: 8px; width: 100%;
  border: 0; background: transparent; cursor: pointer; padding: 6px 0;
  font: 600 12px 'Inter', sans-serif; color: ${C.muted};
  text-transform: uppercase; letter-spacing: .05em;
}
.adv-h:hover { color: ${C.ink}; }
.adv-c { display: inline-block; width: 12px; }
.adv-b { padding-top: 10px; }

/* ================================================================== */
/*  Synthèse didactique                                                */
/* ================================================================== */
.sy-l { margin: 0 0 10px; }
.sy-l:last-child { margin-bottom: 0; }
.sy-ok b { color: #7FD9C0; }
.sy-ko { color: #F0A58C; }
.sy-ko b { color: #F0A58C; }
.sy-note {
  font-size: 14px; opacity: .82; border-left: 2px solid rgba(255,255,255,.22);
  padding-left: 12px; margin-top: 14px;
}

/* ================================================================== */
/*  Tuiles plus compactes                                              */
/* ================================================================== */
.stat { padding: 11px 13px 10px; border-radius: 11px; }
.stat-bar { width: 3px; }
.stat-l { font-size: 11px; margin-bottom: 3px; }
.stat-v { font-size: 17px; line-height: 1.2; }
.stat-s { font-size: 11px; margin-top: 1px; }
.stats { gap: 10px; }

/* ================================================================== */
/*  Graphes                                                            */
/* ================================================================== */
.chart-box { width: 100%; height: 340px; }
.chart-box-sm { height: 200px; }
.chart-head { flex-wrap: wrap; align-items: center; }
.ch-note { font-size: 11px; opacity: .75; }
.chart-card .hint { margin-top: 10px; }

/* ================================================================== */
/*  Tiroir de réglages (mobile) + bandeau                              */
/* ================================================================== */
.drawer-hd { display: none; }
.scrim { display: none; }

@media (max-width: 860px) {
  /* Les réglages quittent le flux : ils s'ouvrent en tiroir plein écran
     depuis le bandeau. Sans ça ils occupent le premier écran et repoussent
     les résultats hors de vue. */
  .settings {
    position: fixed; inset: 0; z-index: 60;
    overflow-y: auto; -webkit-overflow-scrolling: touch;
    background: ${C.paper};
    transform: translateX(-100%);
    transition: transform .24s ease;
    gap: 12px;
    padding:
      max(12px, env(safe-area-inset-top))
      max(12px, env(safe-area-inset-right))
      calc(24px + env(safe-area-inset-bottom))
      max(12px, env(safe-area-inset-left));
  }
  .settings.open { transform: translateX(0); }

  .scrim {
    display: block; position: fixed; inset: 0; z-index: 55;
    background: rgba(18, 36, 29, .45);
  }

  .drawer-hd {
    display: flex; align-items: center; justify-content: space-between;
    position: sticky; top: 0; z-index: 2; margin: -4px 0 2px;
    padding: 8px 2px 12px; background: ${C.paper};
    font-family: 'Space Grotesk', sans-serif; font-size: 17px; font-weight: 700;
  }
  .drawer-hd button {
    width: 44px; height: 44px; border: 1px solid ${C.line}; border-radius: 10px;
    background: ${C.card}; color: ${C.muted}; font-size: 17px; cursor: pointer;
  }

  /* Les tuiles feraient doublon avec le bandeau, qui porte les mêmes chiffres. */
  .stats { display: none; }

  /* Plus de largeur utile pour les données */
  .wrap {
    padding-left: max(12px, env(safe-area-inset-left));
    padding-right: max(12px, env(safe-area-inset-right));
  }
  .panel, .chart-card, .table-card { padding: 14px; }
  .synthese { padding: 16px 16px; font-size: 15px; }
  .results { gap: 14px; }
  .chart-box { height: 300px; }
  .chart-box-sm { height: 180px; }
  .hd { margin-bottom: 16px; }

  /* --- bandeau : les quatre chiffres + accès aux réglages --- */
  .sticky {
    display: flex; align-items: stretch; gap: 0;
    padding-left: env(safe-area-inset-left);
    padding-right: env(safe-area-inset-right);
    padding-bottom: env(safe-area-inset-bottom);
  }
  .sticky-vals {
    flex: 1 1 auto; min-width: 0;
    display: grid; grid-template-columns: 1fr 1fr; gap: 4px 10px;
    border: 0; background: transparent; color: inherit; cursor: pointer;
    font-family: inherit; text-align: left; padding: 8px 6px 8px 12px;
  }
  .sv { display: flex; flex-direction: column; min-width: 0; }
  .sv em {
    font-style: normal; font-size: 9.5px; opacity: .62; letter-spacing: .03em;
    text-transform: uppercase; white-space: nowrap; overflow: hidden;
    text-overflow: ellipsis;
  }
  .sv b {
    font-family: 'Space Grotesk', sans-serif; font-size: 13px; font-weight: 700;
    font-variant-numeric: tabular-nums; white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis; color: #EAF0ED;
  }
  .sv b i { font-style: normal; opacity: .55; margin: 0 3px; }
  /* Sous 360 px les couples « début → fin » ne tiennent plus au corps normal. */
  @media (max-width: 379px) {
    .sticky-vals { gap: 3px 8px; padding-left: 10px; }
    .sv b { font-size: 11.5px; }
    .sv b i { margin: 0 2px; }
    .sv em { font-size: 9px; }
  }

  .sticky-cfg {
    flex: 0 0 auto; width: 56px; border: 0; border-left: 1px solid rgba(255,255,255,.14);
    background: transparent; color: #EAF0ED; cursor: pointer;
    display: flex; align-items: center; justify-content: center;
  }
}

/* Sur grand écran le bandeau n'existe pas, les réglages restent collés. */
@media (min-width: 861px) {
  .settings { position: sticky; top: 20px; }
  .panel { position: static; }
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
  /* Contrôles ajoutés avec les presets, l'inflation et le bloc avancé */
  .preset-row button { min-height: 44px; font-size: 13px; }
  .tgl { min-height: 44px; padding: 0 14px 0 11px; font-size: 13px; }
  .adv-h { min-height: 44px; }
  .sticky-cfg { min-height: 44px; }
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
