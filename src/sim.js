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
  let totalInterest = 0;
  let depletedAge = null;

  const pt = (x, baseline, phase, retraitAn = 0) => {
    const cap = Math.min(baseline, Math.max(balance, 0));
    const int = Math.max(balance - baseline, 0);
    const k = defl(x);
    return {
      x,
      capital: cap,
      interets: int,
      bal: Math.max(balance, 0),
      phase,
      retraitAn,
      // mêmes grandeurs en euros d'aujourd'hui
      capitalR: cap * k,
      interetsR: int * k,
      balR: Math.max(balance, 0) * k,
      retraitAnR: retraitAn * k,
    };
  };

  const points = [pt(age, contribCum, "acc")];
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
    for (const d of depots) {
      const amt = montantFlux(d, mm, yearIdx);
      balance += amt;
      contribCum += amt;
      dep += amt;
    }
    for (const w of retraitsP1) {
      const amt = montantFlux(w, mm, yearIdx);
      balance -= amt;
      contribCum -= amt;
      ret += amt;
    }
    retraitAnneeAcc += ret;
    if (balance <= 0 && depletedAge === null) {
      depletedAge = age + m / 12;
      balance = 0;
      rec(m, "acc", soldeDebut, dep, ret, intr);
      points.push(pt(age + m / 12, contribCum, "acc", retraitAnneeAcc));
      break acc;
    }
    rec(m, "acc", soldeDebut, dep, ret, intr);
    if (m % 12 === 0) {
      points.push(pt(age + m / 12, contribCum, "acc", retraitAnneeAcc));
      retraitAnneeAcc = 0;
    }
  }

  const pot = balance;
  const ageRetraite = age + dureeEpargne;
  const retraitsParAn = [];

  if (depletedAge === null && phase2) {
    // Bascule : tout l'accumulé devient le capital de départ de la retraite.
    points.push(pt(ageRetraite, pot, "ret"));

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
          points.push(pt(ageRetraite + ry, pot, "ret", retraitAnnee));
          break ret;
        }
        rec(m, "ret", soldeDebut, 0, retMois, intr);
      }
      retraitsParAn.push(retraitAnnee);
      points.push(pt(ageRetraite + ry, pot, "ret", retraitAnnee));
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
    // Facteur de conversion en euros d'aujourd'hui à la fin de la simulation.
    deflateurFin: defl(dureeMaxAge),
    finalBalanceR: finalBalance * defl(dureeMaxAge),
    potR: pot * defl(ageRetraite),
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

/* Le retrait qui laisse le capital À L'ÉQUILIBRE : le solde de fin de retraite
   égale celui de la bascule. La courbe du capital est alors horizontale — on
   ne consomme que ce que le rendement produit, ni plus ni moins.

   C'est bien un équilibre en euros courants. En pouvoir d'achat le capital
   s'érode quand même de l'inflation : c'est ce que montre l'affichage « en
   euros d'aujourd'hui », et c'est une information, pas un défaut du réglage. */
export function solveEquilibre(params) {
  const { pot, phase2 } = runSim(params);
  if (!phase2) return { ok: false, reason: "nophase2" };
  if (!(pot > 0)) return { ok: false, reason: "nopot" };
  if (!(params.dureeRetraite > 0)) return { ok: false, reason: "nopot" };

  const brut = solveMaxRetrait(params, pot, { arrondi: "brut" });
  if (!brut.ok) return { ...brut, cible: pot };

  const ecart = (p) => Math.abs(runSim(p).finalBalance - pot);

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
    return { ok: true, taux, clamped: brut.clamped, cible: pot };
  }

  // Mode € : les montants sont des euros entiers, même raisonnement.
  const bas = scaleRetraits(params.retraitsP2, brut.scale);
  const haut = params.retraitsP2.map((w, i) => ({ ...w, montant: bas[i].montant + 1 }));
  const retenus =
    ecart({ ...params, retraitsP2: haut }) < ecart({ ...params, retraitsP2: bas })
      ? haut
      : bas;
  return {
    ok: true,
    montants: retenus,
    retraitAn1: retraitAnnuel(retenus),
    cible: pot,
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
