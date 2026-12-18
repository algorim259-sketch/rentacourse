// Copie automatique de src/lib/calc.js (ne pas modifier ici : relancer node site/fabriquer-site.mjs)
// Seuils du verdict par défaut : LE SEUL endroit à changer (copie Kotlin : VerdictDefaults.kt).
// Chaque livreur peut les modifier dans Réglages → Verdict (settings.orangeThreshold, greenThreshold, minShekelsPerKm).
export const VERDICT_DEFAULTS = { orange: 75, green: 95, minPerKm: 5 };

// Seuils à utiliser : ceux des Réglages, sinon ceux par défaut
export function thresholdsFor(settings) {
  const s = settings || {};
  const pick = (v, d) => (Number(v) > 0 ? Number(v) : d);
  return {
    orange: pick(s.orangeThreshold, VERDICT_DEFAULTS.orange),
    green: pick(s.greenThreshold, VERDICT_DEFAULTS.green),
    minPerKm: pick(s.minShekelsPerKm, VERDICT_DEFAULTS.minPerKm),
  };
}

// Règle du verdict (même règle dans la bulle, BubbleService.kt) :
//   rouge  : moins de 75 ₪/h
//   orange : de 75 à 95 ₪/h, ou 95 ₪/h et plus mais moins de 5 ₪/km
//   vert   : 95 ₪/h et plus ET au moins 5 ₪/km
export function verdictFor(hourlyRate, perKm, settings) {
  const th = thresholdsFor(settings);
  if (hourlyRate >= th.green && perKm >= th.minPerKm) return 'green';
  if (hourlyRate >= th.orange) return 'orange';
  return 'red';
}

export function isRushHour(date = new Date()) {
  const h = date.getHours() + date.getMinutes() / 60;
  return (h >= 7 && h < 9.5) || (h >= 16.5 && h < 19.5);
}

export function estimateMinutes(km, vehicle, settings, date = new Date()) {
  if (!km || km <= 0) return 0;
  const speeds = settings.speeds[vehicle] || settings.speeds.scooter;
  const speed = isRushHour(date) ? speeds.rush : speeds.normal;
  return Math.round((km / speed) * 60);
}

export function computeOffer({
  price,
  totalKm,
  stops = 2,
  readyMinutes = null,
  settings,
  routeMinutes = null,
  toVenueMinutes = null, // trajet toi → resto (Google), pour savoir combien de « prête dans » reste à attendre
  estimatedMinutes = 0, // part de routeMinutes estimée avec les km (pas Google) : le coefficient perso ne s'y applique pas
  personal = null, // Premium : { driveFactor, waitMinutes, handoverMinutes } appris (voir profile.js)
  addOn = false, // commande ajoutée : seul le détour (km de l'offre) compte
  addOnAtVenue = true, // commande ajoutée dont le resto est celui où tu es déjà (voir addOnSameVenue)
}) {
  // Commande ajoutée d'un AUTRE resto (10 déc.) : il faut s'y arrêter, son temps au resto compte comme d'habitude
  const atVenue = addOn && addOnAtVenue;
  // Le coefficient perso corrige le temps Google (il a été appris en comparant à Google)
  const driveMinutes =
    routeMinutes != null
      ? personal
        ? Math.round((routeMinutes - estimatedMinutes) * personal.driveFactor) + estimatedMinutes
        : routeMinutes
      : estimateMinutes(totalKm, settings.vehicle, settings);
  const learnedWait = personal ? personal.waitMinutes : null;
  const usedLearnedWait = readyMinutes == null && !atVenue && learnedWait != null;
  // « Prête dans X min » : tu roules vers le resto pendant qu'il prépare, tu n'attends que ce qui reste
  // (même règle que la bulle). Sans trajet toi → resto connu, toute la préparation compte.
  const toVenue =
    routeMinutes != null && toVenueMinutes != null
      ? personal
        ? Math.round(toVenueMinutes * personal.driveFactor)
        : toVenueMinutes
      : 0;
  // Temps au resto (« attente ») = ce qui reste de la préparation + la récupération (25 nov. : la récupération
  // est comptée au resto, plus dans la remise). « Prête » : au moins 1 min 30 sur place (décision d'Allan,
  // 25 nov. ; avant 3 min). L'attente apprise inclut déjà la récupération. Commande ajoutée : déjà sur place.
  // Réglage « Automatique » (30 nov.) : temps au resto et remise = tes vrais temps mesurés (au moins
  // 5 mesures, sinon ton réglage). Le temps au resto appris comprend déjà la récupération.
  const auto = !!settings.autoTimes && !!personal;
  const autoStay = auto && personal.venueStayMinutes != null ? personal.venueStayMinutes : null;
  const autoHandover = auto && personal.autoHandoverMinutes != null ? personal.autoHandoverMinutes : null;
  const pickup = usedLearnedWait || atVenue || autoStay != null ? 0 : settings.pickupMinutes ?? 0.5;
  // Resto déjà mesuré au moins 2 fois (10 déc.) : son vrai temps sur place sert de minimum, même « prête ».
  // Réglage manuel : jamais moins que ton minimum ; « Automatique » : le temps de ce resto tel quel.
  const restoStay = personal && personal.venueStayAtMinutes != null ? personal.venueStayAtMinutes : null;
  const baseFloor = autoStay ?? settings.minVenueMinutes ?? 1.5;
  const venueFloor = atVenue ? 0 : restoStay == null ? baseFloor : auto ? restoStay : Math.max(restoStay, baseFloor);
  const waitMinutes =
    readyMinutes != null
      ? Math.max(readyMinutes - toVenue + pickup, venueFloor)
      : atVenue
        ? 0
        : usedLearnedWait
          ? learnedWait
          : settings.waitMinutes + pickup;
  const extraStopMinutes = Math.max(0, (stops || 2) - 2) * (settings.stopMinutes ?? 3);
  // Remise chez le client = le réglage (2 min par défaut). La remise apprise (≈ 4 min, gonflée par le
  // stationnement et l'attente de l'offre suivante) n'est plus utilisée : décision d'Allan, 25 nov.
  // Avec « Automatique » : la remise apprise (sinon le réglage).
  const handoverMinutes = Math.round((autoHandover ?? settings.dropoffMinutes ?? 2) * 10) / 10;

  const totalMinutes = Math.round((driveMinutes + waitMinutes + handoverMinutes + extraStopMinutes) * 10) / 10;
  const costPerKm = settings.costPerKm ?? 0;
  const netPrice = costPerKm > 0 ? Math.max(0, price - costPerKm * totalKm) : price;
  const hourlyRate = totalMinutes > 0 ? Math.round((netPrice / (totalMinutes / 60)) * 10) / 10 : 0;
  const perKm = totalKm > 0 ? Math.round((price / totalKm) * 10) / 10 : 0;

  const verdict = verdictFor(hourlyRate, perKm, settings);

  return { driveMinutes, waitMinutes, extraStopMinutes, handoverMinutes, totalMinutes, hourlyRate, perKm, netPrice, verdict };
}
