/* ------------------------------------------------------------------ */
/*  Moteur de simulation — pur, sans React, testable seul               */
/* ------------------------------------------------------------------ */

// Plafond du curseur « retrait annuel » — le solveur ne propose jamais au-delà.
export const MAX_TAUX_RETRAIT = 12;

// Sans phase 2, jusqu'où on déroule l'épargne sur le graphe.
export const AGE_FIN_SANS_RETRAITE = 90;

/* Applique un flux € à un mois donné, renvoie le montant (indexé) ou 0 */
function montantFlux(f, mm, yearIdx) {
  const applies = f.freq === "mois" ? true : mm === 1;
  if (!applies) return 0;
  return f.montant * Math.pow(1 + (f.augmentation || 0) / 100, yearIdx);
}

/* Déroule la simulation mois par mois. En plus des points du graphe, il
   renvoie le détail mensuel complet : c'est lui qui alimente le tableau. */
export function runSim({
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
  phase2 = true,
  inflation = 0,
  ageFinSansRetraite = AGE_FIN_SANS_RETRAITE,
}) {
  // Sans phase 2, on ne s'arrête pas à la bascule : l'épargne continue de
  // courir jusqu'à ageFinSansRetraite. Le palier reste marqué sur le graphe,
  // mais il ne déclenche plus de retraits.
  const finAcc = phase2 ? ageBascule : Math.max(ageBascule, ageFinSansRetraite);
  const dureeEpargne = Math.max(0, finAcc - age);
  const mAcc = Math.round(dureeEpargne * 12);

  // Pouvoir d'achat : 1 € à l'âge `a` vaut `defl(a)` € d'aujourd'hui.
  // L'inflation n'est pas une phase — elle court sur toute la timeline,
  // accumulation comprise. C'est un point de vue sur les montants, pas
  // une étape de la simulation.
  const defl = (a) => Math.pow(1 + inflation / 100, -(a - age));

  // Facteur de croissance mensuel selon la fréquence de capitalisation.
  // Le taux saisi est un taux nominal annuel.
  const growth = (rPct, m1) => {
    const r = rPct / 100;
    if (compound === "jour") return Math.pow(1 + r / 365, 365 / 12);
    if (compound === "mois") return 1 + r / 12;
    return m1 % 12 === 0 ? 1 + r : 1; // annuel : crédité en fin d'année
  };

  let balance = capital;
  let contribCum = capital;
  let contribCumR = capital; // versements en euros d'aujourd'hui
  let totalInterest = 0;
  let depletedAge = null;

  /* La ligne de base sépare « ce que j'ai mis » de « ce que ça a rapporté ».
     Elle a sa propre version réelle : déflater la ligne NOMINALE au fil du
     temps la ferait fondre toute seule, et la part verte descendrait même à
     l'équilibre parfait. En phase 1 c'est le cumul des versements, chacun
     déflaté à SA date ; en phase 2 c'est le pot de bascule, figé en euros
     d'aujourd'hui. */
  const pt = (x, baseline, baselineR, phase, retraitAn = 0) => {
    const k = defl(x);
    const bal = Math.max(balance, 0);
    const balR = bal * k;
    return {
      x,
      capital: Math.min(baseline, bal),
      interets: Math.max(bal - baseline, 0),
      bal,
      phase,
      retraitAn,
      capitalR: Math.min(baselineR, balR),
      interetsR: Math.max(balR - baselineR, 0),
      balR,
      retraitAnR: retraitAn * k,
    };
  };

  const points = [pt(age, contribCum, contribCumR, "acc")];
  const months = [];
  let retraitAnneeAcc = 0;

  // Enregistre le mois écoulé — à appeler une fois le solde à jour.
  const rec = (m, phase, soldeDebut, dep, ret, intr) =>
    months.push({
      m,
      phase,
      ageFin: age + m / 12,
      soldeDebut,
      depots: dep,
      retraits: ret,
      interets: intr,
      soldeFin: Math.max(balance, 0),
    });

  // --- Phase 1 : épargne (dépôts + retraits éventuels) ---
  acc: for (let m = 1; m <= mAcc; m++) {
    const soldeDebut = balance;
    balance *= growth(tauxEpargne, m);
    const intr = balance - soldeDebut;
    totalInterest += intr;

    const yearIdx = Math.floor((m - 1) / 12);
    const mm = ((m - 1) % 12) + 1;
    let dep = 0;
    let ret = 0;
    const kMois = defl(age + m / 12);
    for (const d of depots) {
      const amt = montantFlux(d, mm, yearIdx);
      balance += amt;
      contribCum += amt;
      contribCumR += amt * kMois;
      dep += amt;
    }
    for (const w of retraitsP1) {
      const amt = montantFlux(w, mm, yearIdx);
      balance -= amt;
      contribCum -= amt;
      contribCumR -= amt * kMois;
      ret += amt;
    }
    retraitAnneeAcc += ret;
    if (balance <= 0 && depletedAge === null) {
      depletedAge = age + m / 12;
      balance = 0;
      rec(m, "acc", soldeDebut, dep, ret, intr);
      points.push(pt(age + m / 12, contribCum, contribCumR, "acc", retraitAnneeAcc));
      break acc;
    }
    rec(m, "acc", soldeDebut, dep, ret, intr);
    if (m % 12 === 0) {
      points.push(pt(age + m / 12, contribCum, contribCumR, "acc", retraitAnneeAcc));
      retraitAnneeAcc = 0;
    }
  }

  const pot = balance;
  // Le palier est l'âge de bascule, point. Le déduire de la durée d'épargne
  // le faisait glisser à l'âge de fin quand la phase 2 était coupée, et la
  // ligne du graphe se plantait à 90 ans au lieu de 62.
  const ageRetraite = ageBascule;
  const retraitsParAn = [];

  // En euros d'aujourd'hui, le pot de bascule est une constante : c'est le
  // pouvoir d'achat dont on dispose au départ de la retraite.
  const potRef = pot * defl(ageRetraite);

  if (depletedAge === null && phase2) {
    // Bascule : tout l'accumulé devient le capital de départ de la retraite.
    points.push(pt(ageRetraite, pot, potRef, "ret"));

    // --- Phase 2 : retraite ---
    ret: for (let ry = 1; ry <= dureeRetraite; ry++) {
      let retraitAnnee = 0;
      const yearIdx = ry - 1;
      let pctMensuel = 0;
      for (let mm = 1; mm <= 12; mm++) {
        const m = mAcc + (ry - 1) * 12 + mm;
        const soldeDebut = balance;
        balance *= growth(tauxRendRetraite, m);
        const intr = balance - soldeDebut;
        totalInterest += intr;

        let retMois = 0;
        if (modeRetrait === "pct") {
          // % du solde, recalculé au début de chaque année (dynamique)
          if (mm === 1) pctMensuel = (balance * (tauxRetrait / 100)) / 12;
          retMois = pctMensuel;
        } else {
          for (const w of retraitsP2) retMois += montantFlux(w, mm, yearIdx);
        }
        balance -= retMois;
        retraitAnnee += retMois;

        if (balance <= 0 && depletedAge === null) {
          depletedAge = ageRetraite + (ry - 1) + mm / 12;
          balance = 0;
          rec(m, "ret", soldeDebut, 0, retMois, intr);
          retraitsParAn.push(retraitAnnee);
          points.push(pt(ageRetraite + ry, pot, potRef, "ret", retraitAnnee));
          break ret;
        }
        rec(m, "ret", soldeDebut, 0, retMois, intr);
      }
      retraitsParAn.push(retraitAnnee);
      points.push(pt(ageRetraite + ry, pot, potRef, "ret", retraitAnnee));
    }
  }

  const finalBalance = balance;
  const revenuDebut = (retraitsParAn[0] || 0) / 12;
  const revenuFin = (retraitsParAn[retraitsParAn.length - 1] || 0) / 12;

  const dureeMaxAge = phase2 ? ageRetraite + dureeRetraite : finAcc;
  // Y a-t-il le moindre retrait sur toute la simulation ? Sert à décider
  // d'afficher ou non le graphe des retraits.
  const totalRetraits = months.reduce((s, r) => s + r.retraits, 0);

  return {
    points,
    months,
    pot,
    ageRetraite,
    totalContrib: contribCum,
    totalInterest,
    finalBalance,
    depletedAge,
    revenuDebut,
    revenuFin,
    dureeMaxAge,
    phase2,
    totalRetraits,
    // Facteurs de conversion en euros d'aujourd'hui, aux deux bornes utiles.
    deflateurFin: defl(dureeMaxAge),
    deflateurBascule: defl(ageRetraite),
    // Revenus mensuels ramenés en euros d'aujourd'hui, chacun à SA date : un
    // revenu qui monte peut très bien être stable en pouvoir d'achat.
    revenuDebutR: revenuDebut * defl(ageRetraite),
    revenuFinR: revenuFin * defl(dureeMaxAge),
    finalBalanceR: finalBalance * defl(dureeMaxAge),
    potR: potRef,
  };
}

/* Regroupe le détail mensuel par année, chaque année gardant ses 12 mois. */
export function groupYears(months) {
  const years = [];
  for (const r of months) {
    const yi = Math.floor((r.m - 1) / 12);
    let y = years[years.length - 1];
    if (!y || y.yearIdx !== yi) {
      y = {
        yearIdx: yi,
        phase: r.phase,
        ageDebut: r.ageFin - 1 / 12,
        ageFin: r.ageFin,
        soldeDebut: r.soldeDebut,
        soldeFin: r.soldeFin,
        depots: 0,
        retraits: 0,
        interets: 0,
        mois: [],
      };
      years.push(y);
    }
    y.phase = r.phase;
    y.ageFin = r.ageFin;
    y.soldeFin = r.soldeFin;
    y.depots += r.depots;
    y.retraits += r.retraits;
    y.interets += r.interets;
    y.mois.push(r);
  }
  return years;
}

/* Retraits € mis à l'échelle, arrondis à l'euro inférieur : arrondir vers le
   bas ne peut que retirer moins, donc jamais dépasser la cible. */
export const scaleRetraits = (items, k) =>
  items.map((w) => ({ ...w, montant: Math.floor(w.montant * k) }));

/* Total retiré la première année, pour l'affichage du mode € */
export const retraitAnnuel = (items) =>
  items.reduce((s, w) => s + w.montant * (w.freq === "mois" ? 12 : 1), 0);

/* Le retrait qui laisse le capital À L'ÉQUILIBRE RÉEL : en fin de retraite, le
   solde vaut le même POUVOIR D'ACHAT qu'à la bascule. On ne consomme que ce que
   le rendement produit au-delà de l'inflation.

   La cible n'est donc pas `pot` mais `pot × (1+i)^durée` : en euros courants le
   solde doit monter au rythme de l'inflation pour ne rien perdre. C'est plat vu
   « en euros d'aujourd'hui », montant vu en euros courants — les deux disent la
   même chose. Sans inflation les deux cibles se confondent. */
export function solveEquilibre(params) {
  const { pot, phase2 } = runSim(params);
  if (!phase2) return { ok: false, reason: "nophase2" };
  if (!(pot > 0)) return { ok: false, reason: "nopot" };
  if (!(params.dureeRetraite > 0)) return { ok: false, reason: "nopot" };

  const i = (params.inflation || 0) / 100;
  const cible = pot * Math.pow(1 + i, params.dureeRetraite);

  /* Mode € : un montant fixe en euros perd de la valeur chaque année. On
     retirerait donc trop tôt et pas assez tard, et le capital creuserait au
     milieu même avec des extrémités qui collent. Un équilibre RÉEL suppose un
     retrait constant en POUVOIR D'ACHAT : le bouton indexe donc les montants
     sur l'inflation en même temps qu'il les met à l'échelle.
     En mode %, le retrait suit déjà le solde : rien à indexer. */
  const paramsEq =
    params.modeRetrait === "pct"
      ? params
      : {
          ...params,
          retraitsP2: params.retraitsP2.map((w) => ({
            ...w,
            augmentation: params.inflation || 0,
          })),
        };

  const brut = solveMaxRetrait(paramsEq, cible, { arrondi: "brut" });
  if (!brut.ok) return { ...brut, cible };

  const ecart = (p) => Math.abs(runSim(p).finalBalance - cible);

  if (params.modeRetrait === "pct") {
    // Le curseur avance par pas de 0,1 : on garde le cran le plus PROCHE de
    // l'équilibre, pas le cran inférieur. Arrondir vers le bas laisserait
    // systématiquement la courbe remonter.
    const bas = Math.floor(brut.taux * 10) / 10;
    const haut = Math.min(MAX_TAUX_RETRAIT, Math.round((bas + 0.1) * 10) / 10);
    const taux =
      ecart({ ...params, tauxRetrait: haut }) < ecart({ ...params, tauxRetrait: bas })
        ? haut
        : bas;
    return { ok: true, taux, clamped: brut.clamped, cible };
  }

  // Mode € : les montants sont des euros entiers, même raisonnement.
  const bas = scaleRetraits(paramsEq.retraitsP2, brut.scale);
  const haut = paramsEq.retraitsP2.map((w, i) => ({ ...w, montant: bas[i].montant + 1 }));
  const retenus =
    ecart({ ...paramsEq, retraitsP2: haut }) < ecart({ ...paramsEq, retraitsP2: bas })
      ? haut
      : bas;
  return {
    ok: true,
    montants: retenus,
    retraitAn1: retraitAnnuel(retenus),
    indexe: (params.inflation || 0) > 0,
    cible,
  };
}

/* Le retrait le plus élevé qui laisse, en fin de retraite, un capital valant
   au moins la cible. Le solde final décroît quand le retrait monte : une
   dichotomie suffit. Renvoie un taux (mode %) ou un facteur (mode €). */
export function solveMaxRetrait(params, cible, { arrondi = "bas" } = {}) {
  const { modeRetrait, retraitsP2 } = params;

  const soldeFinal = (x) => {
    const p =
      modeRetrait === "pct"
        ? { ...params, tauxRetrait: x }
        : { ...params, retraitsP2: retraitsP2.map((w) => ({ ...w, montant: w.montant * x })) };
    const s = runSim(p);
    return s.depletedAge !== null ? -Infinity : s.finalBalance;
  };

  // Même sans aucun retrait, la cible n'est pas atteignable.
  if (soldeFinal(0) < cible) return { ok: false, reason: "impossible" };

  const dicho = (lo, hi) => {
    for (let i = 0; i < 48; i++) {
      const mid = (lo + hi) / 2;
      if (soldeFinal(mid) >= cible) lo = mid;
      else hi = mid;
    }
    return lo;
  };

  if (modeRetrait === "pct") {
    if (soldeFinal(MAX_TAUX_RETRAIT) >= cible)
      return { ok: true, taux: MAX_TAUX_RETRAIT, clamped: true };
    const exact = dicho(0, MAX_TAUX_RETRAIT);
    // « bas » : on ne dépasse jamais la cible. « brut » : valeur non arrondie,
    // pour que l'appelant choisisse lui-même son cran.
    return {
      ok: true,
      taux: arrondi === "brut" ? exact : Math.floor(exact * 10) / 10,
    };
  }

  // Mode € : le bouton met les montants saisis à l'échelle, il n'en crée pas.
  if (retraitAnnuel(retraitsP2) <= 0) return { ok: false, reason: "nobase" };

  let hi = 1;
  let guard = 0;
  while (soldeFinal(hi) >= cible && guard++ < 40) hi *= 2;
  const scale = dicho(0, hi);
  return {
    ok: true,
    scale,
    retraitAn1: retraitAnnuel(scaleRetraits(retraitsP2, scale)),
  };
}
