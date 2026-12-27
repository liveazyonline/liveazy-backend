import type { Language } from './language.js';

// Every error the API returns: `{ code, message }`. The apps show `message` to the person as is
// and branch on `code`, so messages are plain, short and safe to show, in the request's language.
// Wording matches the apps' own strings (liveazy-app / liveazy-guard-app locales).
const messages = {
  VALIDATION_FAILED: {
    en: 'Some details are missing or not right. Please check and try again.',
    hi: 'कुछ जानकारी छूट गई है या सही नहीं है। कृपया देखकर दोबारा कोशिश करें।',
    gu: 'થોડી માહિતી ખૂટે છે અથવા સાચી નથી. કૃપા કરીને તપાસીને ફરી પ્રયાસ કરો.',
  },
  INVALID_PHONE: {
    en: 'Enter a valid 10-digit mobile number',
    hi: 'सही 10 अंकों का मोबाइल नंबर डालें',
    gu: 'સાચો 10 અંકનો મોબાઇલ નંબર નાખો',
  },
  NO_ACCOUNT: {
    en: 'No account found for this number.',
    hi: 'इस नंबर से कोई अकाउंट नहीं मिला।',
    gu: 'આ નંબર પર કોઈ એકાઉન્ટ મળ્યું નથી.',
  },
  NOT_A_GUARD: {
    en: "This number isn't registered as a guard. Ask your supervisor or the society office to add it.",
    hi: 'यह नंबर गार्ड के रूप में रजिस्टर नहीं है। अपने सुपरवाइज़र या सोसाइटी ऑफ़िस से इसे जुड़वाएँ।',
    gu: 'આ નંબર ગાર્ડ તરીકે રજિસ્ટર નથી. તમારા સુપરવાઇઝર કે સોસાયટી ઑફિસને તે ઉમેરવા કહો.',
  },
  NOT_A_SOCIETY_ADMIN: {
    en: "This number isn't registered as a society admin. Ask the LivEazy team to add it.",
    hi: 'यह नंबर सोसाइटी एडमिन के रूप में रजिस्टर नहीं है। LivEazy टीम से इसे जुड़वाएँ।',
    gu: 'આ નંબર સોસાયટી એડમિન તરીકે રજિસ્ટર નથી. LivEazy ટીમને તે ઉમેરવા કહો.',
  },
  ADMIN_CANNOT_DELETE: {
    en: "You are your society's admin. Hand over the admin role before deleting your account.",
    hi: 'आप अपनी सोसाइटी के एडमिन हैं। अकाउंट डिलीट करने से पहले एडमिन की ज़िम्मेदारी किसी और को सौंपें।',
    gu: 'તમે તમારી સોસાયટીના એડમિન છો. એકાઉન્ટ ડિલીટ કરતાં પહેલાં એડમિનની જવાબદારી બીજાને સોંપો.',
  },
  SOS_NOT_ACTIVE: {
    en: 'This SOS is already closed.',
    hi: 'यह SOS पहले ही बंद हो चुका है।',
    gu: 'આ SOS પહેલેથી બંધ થઈ ગયું છે.',
  },
  COMPLAINT_CLOSED: {
    en: 'This complaint is closed.',
    hi: 'यह शिकायत बंद हो चुकी है।',
    gu: 'આ ફરિયાદ બંધ થઈ ગઈ છે.',
  },
  COMPLAINT_STATE: {
    en: 'This complaint has already moved on. Please refresh and try again.',
    hi: 'यह शिकायत आगे बढ़ चुकी है। कृपया रीफ़्रेश करके फिर कोशिश करें।',
    gu: 'આ ફરિયાદ આગળ વધી ગઈ છે. કૃપા કરીને રિફ્રેશ કરીને ફરી પ્રયાસ કરો.',
  },
  TOO_MANY_COMPLAINTS: {
    en: 'This flat already has many open complaints. Please wait until some are fixed.',
    hi: 'इस फ़्लैट की कई शिकायतें अभी खुली हैं। कुछ के निपटने तक इंतज़ार करें।',
    gu: 'આ ફ્લેટની ઘણી ફરિયાદો હજુ ખુલ્લી છે. થોડી પતે ત્યાં સુધી રાહ જુઓ.',
  },
  BLOCK_TAKEN: {
    en: 'A block with this name already exists, or has already been requested.',
    hi: 'इस नाम का ब्लॉक पहले से है, या उसकी रिक्वेस्ट पहले ही भेजी जा चुकी है।',
    gu: 'આ નામનો બ્લોક પહેલેથી છે, અથવા તેની રિક્વેસ્ટ અગાઉ મોકલાઈ ગઈ છે.',
  },
  TOO_MANY_OPEN_REQUESTS: {
    en: 'You already have many requests waiting. Please wait for the LivEazy team to answer them.',
    hi: 'आपकी कई रिक्वेस्ट अभी जवाब के इंतज़ार में हैं। LivEazy टीम के जवाब का इंतज़ार करें।',
    gu: 'તમારી ઘણી રિક્વેસ્ટ હજુ જવાબની રાહમાં છે. LivEazy ટીમના જવાબની રાહ જુઓ.',
  },
  INVALID_OTP: {
    en: 'That code is incorrect. Please try again.',
    hi: 'यह कोड गलत है। कृपया दोबारा कोशिश करें।',
    gu: 'આ કોડ ખોટો છે. કૃપા કરીને ફરી પ્રયાસ કરો.',
  },
  OTP_EXPIRED: {
    en: 'This code has expired. Ask for a new one.',
    hi: 'यह कोड पुराना हो गया है। नया कोड मँगवाएँ।',
    gu: 'આ કોડની મુદત પૂરી થઈ ગઈ છે. નવો કોડ મંગાવો.',
  },
  TOO_MANY_ATTEMPTS: {
    en: 'Too many wrong tries. Ask for a new code.',
    hi: 'बहुत बार गलत कोड डाला गया। नया कोड मँगवाएँ।',
    gu: 'ઘણી વાર ખોટો કોડ નાખ્યો. નવો કોડ મંગાવો.',
  },
  RESEND_TOO_SOON: {
    en: 'A code was just sent. Please wait a few seconds before asking again.',
    hi: 'अभी-अभी कोड भेजा गया है। दोबारा माँगने से पहले कुछ सेकंड रुकें।',
    gu: 'હમણાં જ કોડ મોકલ્યો છે. ફરી માંગતા પહેલા થોડી સેકન્ડ રાહ જુઓ.',
  },
  RATE_LIMITED: {
    en: 'Too many requests. Please wait a while and try again.',
    hi: 'बहुत ज़्यादा कोशिशें हो गईं। थोड़ी देर बाद दोबारा कोशिश करें।',
    gu: 'ઘણા બધા પ્રયાસ થયા. થોડી વાર પછી ફરી પ્રયાસ કરો.',
  },
  OTP_SEND_FAILED: {
    en: "Couldn't send the code. Please try again.",
    hi: 'कोड नहीं भेजा जा सका। कृपया दोबारा कोशिश करें।',
    gu: 'કોડ મોકલી શકાયો નહીં. કૃપા કરીને ફરી પ્રયાસ કરો.',
  },
  UNAUTHORIZED: {
    en: 'Your session has expired. Please sign in again.',
    hi: 'आपका सेशन खत्म हो गया है। कृपया फिर से साइन इन करें।',
    gu: 'તમારું સેશન પૂરું થઈ ગયું છે. કૃપા કરીને ફરી સાઇન ઇન કરો.',
  },
  ACCOUNT_DISABLED: {
    en: 'Your account has been turned off. Please contact your society office.',
    hi: 'आपका अकाउंट बंद कर दिया गया है। कृपया अपनी सोसाइटी ऑफ़िस से संपर्क करें।',
    gu: 'તમારું એકાઉન્ટ બંધ કરી દેવામાં આવ્યું છે. કૃપા કરીને તમારી સોસાયટી ઑફિસનો સંપર્ક કરો.',
  },
  NOT_ALLOWED: {
    en: "You can't do this for this flat.",
    hi: 'आप इस फ़्लैट के लिए यह नहीं कर सकते।',
    gu: 'તમે આ ફ્લેટ માટે આ કરી શકતા નથી.',
  },
  ALREADY_IN_FLAT: {
    en: 'This number is already in this flat.',
    hi: 'यह नंबर पहले से इस फ़्लैट में है।',
    gu: 'આ નંબર પહેલેથી આ ફ્લેટમાં છે.',
  },
  THATS_YOU: {
    en: "That's your own number.",
    hi: 'यह आपका अपना नंबर है।',
    gu: 'આ તમારો પોતાનો નંબર છે.',
  },
  HAS_TENANT: {
    en: 'This flat already has a tenant. Remove them first to add a new one.',
    hi: 'इस फ़्लैट में पहले से किराएदार है। नया जोड़ने के लिए पहले उन्हें हटाएँ।',
    gu: 'આ ફ્લેટમાં પહેલેથી ભાડૂઆત છે. નવા ઉમેરવા પહેલા તેમને દૂર કરો.',
  },
  OWNER_HAS_PEOPLE: {
    en: 'Other people still live in your flat. Remove them first, or ask your society office.',
    hi: 'आपके फ़्लैट में अभी और लोग हैं। पहले उन्हें हटाएं, या अपनी सोसाइटी ऑफ़िस से पूछें।',
    gu: 'તમારા ફ્લેટમાં હજી બીજા લોકો છે. પહેલા તેમને દૂર કરો, અથવા તમારી સોસાયટી ઑફિસને પૂછો.',
  },
  UNPAID_DUES: {
    en: 'Your flat has unpaid dues. Please pay them before deleting your account.',
    hi: 'आपके फ़्लैट का बकाया बाकी है। अकाउंट हटाने से पहले उसे चुकाएं।',
    gu: 'તમારા ફ્લેટનું બાકી લેણું છે. એકાઉન્ટ ડિલીટ કરતા પહેલા તે ભરો.',
  },
  TOO_MANY_FEEDBACK: {
    en: 'You have sent a lot of feedback today. Please try again tomorrow.',
    hi: 'आपने आज बहुत फ़ीडबैक भेज दिया है। कृपया कल फिर कोशिश करें।',
    gu: 'તમે આજે ઘણો ફીડબૅક મોકલ્યો છે. કૃપા કરીને કાલે ફરી પ્રયાસ કરો.',
  },
  TOO_MANY_PEOPLE: {
    en: 'This household already has the most people it can have.',
    hi: 'इस परिवार में इससे ज़्यादा लोग नहीं जोड़े जा सकते।',
    gu: 'આ પરિવારમાં આનાથી વધુ લોકો ઉમેરી શકાતા નથી.',
  },
  TOO_MANY_INVITES: {
    en: 'Too many invites today. Please try again tomorrow.',
    hi: 'आज बहुत ज़्यादा न्योते भेजे जा चुके हैं। कृपया कल फिर कोशिश करें।',
    gu: 'આજે ઘણા બધા આમંત્રણ મોકલાઈ ગયા છે. કૃપા કરીને કાલે ફરી પ્રયાસ કરો.',
  },
  ALREADY_DECIDED: {
    en: 'Someone from your flat already answered this visitor.',
    hi: 'आपके फ़्लैट से किसी ने पहले ही इस विज़िटर का जवाब दे दिया है।',
    gu: 'તમારા ફ્લેટમાંથી કોઈએ પહેલેથી આ મુલાકાતીનો જવાબ આપી દીધો છે.',
  },
  FLAT_NOT_FOUND: {
    en: "There's no such flat in this society. Check the flat number.",
    hi: 'इस सोसाइटी में ऐसा कोई फ़्लैट नहीं है। फ़्लैट नंबर जाँचें।',
    gu: 'આ સોસાયટીમાં આવો કોઈ ફ્લેટ નથી. ફ્લેટ નંબર તપાસો.',
  },
  PASS_USED: {
    en: 'This pass has already been used.',
    hi: 'यह पास पहले ही इस्तेमाल हो चुका है।',
    gu: 'આ પાસ પહેલેથી વપરાઈ ગયો છે.',
  },
  INVALID_DAYS: {
    en: 'Pick days from today onwards, with the end after the start.',
    hi: 'आज या उसके बाद के दिन चुनें, और आखिरी दिन शुरुआत के बाद हो।',
    gu: 'આજથી કે પછીના દિવસો પસંદ કરો, અને છેલ્લો દિવસ શરૂઆત પછી હોય.',
  },
  ALREADY_REGISTERED: {
    en: 'This vehicle is already registered in the society.',
    hi: 'यह गाड़ी पहले से सोसाइटी में रजिस्टर है।',
    gu: 'આ વાહન પહેલેથી સોસાયટીમાં રજિસ્ટર છે.',
  },
  INVALID_NUMBER: {
    en: 'Enter a valid vehicle number, like GJ 01 AB 1234.',
    hi: 'सही गाड़ी नंबर डालें, जैसे GJ 01 AB 1234।',
    gu: 'સાચો વાહન નંબર નાખો, જેમ કે GJ 01 AB 1234.',
  },
  NOT_A_MEMBER: {
    en: "That person isn't a member of this flat.",
    hi: 'यह व्यक्ति इस फ़्लैट का सदस्य नहीं है।',
    gu: 'આ વ્યક્તિ આ ફ્લેટના સભ્ય નથી.',
  },
  AMOUNT_TOO_HIGH: {
    en: 'The amount is more than what is pending for this flat.',
    hi: 'रकम इस फ़्लैट की बाकी रकम से ज़्यादा है।',
    gu: 'રકમ આ ફ્લેટની બાકી રકમ કરતાં વધારે છે.',
  },
  NOTHING_PENDING: {
    en: 'Nothing is pending for this flat.',
    hi: 'इस फ़्लैट का कुछ भी बाकी नहीं है।',
    gu: 'આ ફ્લેટનું કંઈ બાકી નથી.',
  },
  CLAIM_WAITING: {
    en: 'A payment for this flat is already being checked. Please wait for the office.',
    hi: 'इस फ़्लैट का एक पेमेंट पहले से चेक हो रहा है। ऑफ़िस के जवाब का इंतज़ार करें।',
    gu: 'આ ફ્લેટનું એક પેમેન્ટ પહેલેથી ચેક થઈ રહ્યું છે. ઑફિસના જવાબની રાહ જુઓ.',
  },
  CLAIM_DECIDED: {
    en: 'This payment was already checked.',
    hi: 'यह पेमेंट पहले ही चेक हो चुका है।',
    gu: 'આ પેમેન્ટ પહેલેથી ચેક થઈ ગયું છે.',
  },
  UTR_USED: {
    en: 'This UPI reference number was already used.',
    hi: 'यह UPI रेफ़रेंस नंबर पहले ही इस्तेमाल हो चुका है।',
    gu: 'આ UPI રેફરન્સ નંબર પહેલેથી વપરાઈ ગયો છે.',
  },
  NOT_EDITABLE: {
    en: 'Only cash payments can be changed.',
    hi: 'सिर्फ़ कैश पेमेंट बदले जा सकते हैं।',
    gu: 'ફક્ત કૅશ પેમેન્ટ બદલી શકાય છે.',
  },
  NOT_REVERSIBLE: {
    en: 'This payment can’t be reversed.',
    hi: 'यह पेमेंट वापस नहीं किया जा सकता।',
    gu: 'આ પેમેન્ટ પાછું કરી શકાતું નથી.',
  },
  QR_NOT_SET_UP: {
    en: "Your society hasn't set up payment by QR yet. Please contact the office.",
    hi: 'आपकी सोसाइटी ने अभी QR से पेमेंट सेट नहीं किया है। ऑफ़िस से बात करें।',
    gu: 'તમારી સોસાયટીએ હજી QR થી પેમેન્ટ સેટ નથી કર્યું. ઑફિસનો સંપર્ક કરો.',
  },
  GATEWAY_NOT_READY: {
    en: 'Online payment is not available yet.',
    hi: 'ऑनलाइन पेमेंट अभी उपलब्ध नहीं है।',
    gu: 'ઑનલાઇન પેમેન્ટ હજી ઉપલબ્ધ નથી.',
  },
  ALREADY_PAID: {
    en: 'This bill is already paid.',
    hi: 'यह बिल पहले ही भरा जा चुका है।',
    gu: 'આ બિલ પહેલેથી ભરાઈ ગયું છે.',
  },
  PAYMENT_FAILED: {
    en: "The payment didn't go through. No money was taken; please try again.",
    hi: 'पेमेंट नहीं हो पाया। कोई पैसा नहीं कटा; कृपया दोबारा कोशिश करें।',
    gu: 'પેમેન્ટ થયું નહીં. કોઈ પૈસા કપાયા નથી; કૃપા કરીને ફરી પ્રયાસ કરો.',
  },
  NOT_BOOKABLE: {
    en: "This amenity can't be booked; it's open to everyone.",
    hi: 'यह सुविधा बुक नहीं होती; यह सबके लिए खुली है।',
    gu: 'આ સુવિધા બુક થતી નથી; તે બધા માટે ખુલ્લી છે.',
  },
  DAYS_TAKEN: {
    en: 'Someone has just booked some of these days. Please pick other days.',
    hi: 'किसी ने अभी इनमें से कुछ दिन बुक कर लिए हैं। कृपया दूसरे दिन चुनें।',
    gu: 'કોઈએ હમણાં જ આમાંથી કેટલાક દિવસ બુક કરી લીધા છે. કૃપા કરીને બીજા દિવસ પસંદ કરો.',
  },
  CANT_CANCEL: {
    en: "This booking can't be cancelled any more.",
    hi: 'यह बुकिंग अब रद्द नहीं हो सकती।',
    gu: 'આ બુકિંગ હવે રદ થઈ શકે નહીં.',
  },
  NOT_YOUR_BOOKING: {
    en: 'Only the person who made this booking can cancel it.',
    hi: 'यह बुकिंग सिर्फ़ वही व्यक्ति रद्द कर सकता है जिसने इसे बुक किया है।',
    gu: 'આ બુકિંગ ફક્ત તે જ વ્યક્તિ રદ કરી શકે છે જેણે તે બુક કરી છે.',
  },
  IN_YOUR_FLAT: {
    en: "This person lives in your flat, so they're alerted anyway.",
    hi: 'यह व्यक्ति आपके फ़्लैट में रहते हैं, इसलिए उन्हें वैसे भी सूचना जाती है।',
    gu: 'આ વ્યક્તિ તમારા ફ્લેટમાં રહે છે, એટલે તેમને આમ પણ જાણ થાય છે.',
  },
  LIMIT_REACHED: {
    en: 'You can add up to 3 emergency contacts.',
    hi: 'आप ज़्यादा से ज़्यादा 3 इमरजेंसी कॉन्टैक्ट जोड़ सकते हैं।',
    gu: 'તમે વધુમાં વધુ 3 ઇમરજન્સી કૉન્ટેક્ટ ઉમેરી શકો છો.',
  },
  ALREADY_ADDED: {
    en: 'This number is already one of your emergency contacts.',
    hi: 'यह नंबर पहले से आपके इमरजेंसी कॉन्टैक्ट में है।',
    gu: 'આ નંબર પહેલેથી તમારા ઇમરજન્સી કૉન્ટેક્ટમાં છે.',
  },
  SOS_CLOSED: {
    en: 'This SOS has already ended.',
    hi: 'यह SOS पहले ही खत्म हो चुका है।',
    gu: 'આ SOS પહેલેથી પૂરું થઈ ગયું છે.',
  },
  FORBIDDEN: {
    en: "You don't have access to this.",
    hi: 'आपको इसकी अनुमति नहीं है।',
    gu: 'તમને આની પરવાનગી નથી.',
  },
  NOT_FOUND: {
    en: "We couldn't find that.",
    hi: 'यह नहीं मिला।',
    gu: 'આ મળ્યું નહીં.',
  },
  INTERNAL: {
    en: 'Something went wrong. Please try again.',
    hi: 'कुछ गड़बड़ हो गई। कृपया दोबारा कोशिश करें।',
    gu: 'કંઈક ખોટું થયું. કૃપા કરીને ફરી પ્રયાસ કરો.',
  },
} as const satisfies Record<string, Record<Language, string>>;

export type ErrorCode = keyof typeof messages;

const statuses: Record<ErrorCode, number> = {
  VALIDATION_FAILED: 400,
  INVALID_PHONE: 400,
  NO_ACCOUNT: 404,
  NOT_A_GUARD: 404,
  NOT_A_SOCIETY_ADMIN: 403,
  SOS_NOT_ACTIVE: 409,
  COMPLAINT_CLOSED: 409,
  BLOCK_TAKEN: 409,
  TOO_MANY_OPEN_REQUESTS: 409,
  COMPLAINT_STATE: 409,
  TOO_MANY_COMPLAINTS: 409,
  ADMIN_CANNOT_DELETE: 409,
  INVALID_OTP: 400,
  OTP_EXPIRED: 400,
  TOO_MANY_ATTEMPTS: 429,
  RESEND_TOO_SOON: 429,
  RATE_LIMITED: 429,
  OTP_SEND_FAILED: 502,
  UNAUTHORIZED: 401,
  ACCOUNT_DISABLED: 403,
  NOT_ALLOWED: 403,
  ALREADY_IN_FLAT: 409,
  THATS_YOU: 409,
  HAS_TENANT: 409,
  TOO_MANY_PEOPLE: 409,
  OWNER_HAS_PEOPLE: 409,
  UNPAID_DUES: 409,
  TOO_MANY_INVITES: 429,
  TOO_MANY_FEEDBACK: 429,
  ALREADY_DECIDED: 409,
  FLAT_NOT_FOUND: 404,
  PASS_USED: 409,
  INVALID_DAYS: 422,
  ALREADY_REGISTERED: 409,
  INVALID_NUMBER: 422,
  NOT_A_MEMBER: 422,
  ALREADY_PAID: 409,
  AMOUNT_TOO_HIGH: 409,
  NOTHING_PENDING: 409,
  CLAIM_WAITING: 409,
  CLAIM_DECIDED: 409,
  UTR_USED: 409,
  NOT_EDITABLE: 409,
  NOT_REVERSIBLE: 409,
  QR_NOT_SET_UP: 409,
  GATEWAY_NOT_READY: 409,
  PAYMENT_FAILED: 402,
  NOT_BOOKABLE: 422,
  DAYS_TAKEN: 409,
  CANT_CANCEL: 409,
  NOT_YOUR_BOOKING: 403,
  IN_YOUR_FLAT: 409,
  LIMIT_REACHED: 409,
  ALREADY_ADDED: 409,
  SOS_CLOSED: 409,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  INTERNAL: 500,
};

// Throw from anywhere in a request; the error handler turns it into the response.
export class AppError extends Error {
  readonly statusCode: number;

  constructor(
    readonly code: ErrorCode,
    // Extra fields for the response body (e.g. retryAfterSeconds); never personal data.
    readonly details?: Record<string, unknown>,
    options?: ErrorOptions,
  ) {
    super(code, options);
    this.name = 'AppError';
    this.statusCode = statuses[code];
  }
}

export function errorMessage(code: ErrorCode, language: Language) {
  return messages[code][language];
}

export function statusOf(code: ErrorCode) {
  return statuses[code];
}
