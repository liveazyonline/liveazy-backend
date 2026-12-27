import type { Language } from './language.js';

// Notification text in each device's language. Names and flats are inserted as they are.
type Text = { title: string; body: string };
type Strings = Record<Language, Text>;

const fill = (text: Text, values: Record<string, string>) => {
  const apply = (s: string) =>
    s.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? '');
  return { title: apply(text.title), body: apply(text.body) };
};

const strings = {
  flatInvite: {
    en: { title: '{by} added you to {flat}', body: 'Open LivEazy to join.' },
    hi: {
      title: '{by} ने आपको {flat} में जोड़ा',
      body: 'जुड़ने के लिए LivEazy खोलें।',
    },
    gu: {
      title: '{by} એ તમને {flat} માં ઉમેર્યા',
      body: 'જોડાવા માટે LivEazy ખોલો.',
    },
  },
  memberJoined: {
    en: {
      title: '{name} joined {flat}',
      body: "Don't know them? Remove them in Manage people.",
    },
    hi: {
      title: '{name} {flat} से जुड़ गए',
      body: 'नहीं पहचानते? मैनेज पीपल में उन्हें हटा दें।',
    },
    gu: {
      title: '{name} {flat} માં જોડાયા',
      body: 'ઓળખતા નથી? મેનેજ પીપલમાં તેમને કાઢી નાખો.',
    },
  },
  inviteDeclined: {
    en: {
      title: "{name} didn't join {flat}",
      body: 'The number may be wrong. Check it and add them again.',
    },
    hi: {
      title: '{name} {flat} से नहीं जुड़े',
      body: 'नंबर गलत हो सकता है। जाँचकर दोबारा जोड़ें।',
    },
    gu: {
      title: '{name} {flat} માં ન જોડાયા',
      body: 'નંબર ખોટો હોઈ શકે. તપાસીને ફરી ઉમેરો.',
    },
  },
  visitorRequest: {
    en: { title: '{name} is at the gate', body: 'For {flat}. Let them in?' },
    hi: { title: '{name} गेट पर हैं', body: '{flat} के लिए। अंदर आने दें?' },
    gu: { title: '{name} ગેટ પર છે', body: '{flat} માટે. અંદર આવવા દઈએ?' },
  },
  visitorArrived: {
    en: { title: '{name} has arrived', body: 'Came in with your gate pass.' },
    hi: { title: '{name} आ गए हैं', body: 'आपके गेट पास से अंदर आए।' },
    gu: { title: '{name} આવી ગયા છે', body: 'તમારા ગેટ પાસથી અંદર આવ્યા.' },
  },
  visitorApproved: {
    en: { title: '{name} was let in', body: '{by} approved.' },
    hi: { title: '{name} को अंदर आने दिया', body: '{by} ने मंज़ूरी दी।' },
    gu: { title: '{name} ને અંદર આવવા દીધા', body: '{by} એ મંજૂરી આપી.' },
  },
  visitorDenied: {
    en: { title: '{name} was not let in', body: '{by} declined.' },
    hi: { title: '{name} को अंदर नहीं आने दिया', body: '{by} ने मना किया।' },
    gu: { title: '{name} ને અંદર આવવા ન દીધા', body: '{by} એ ના પાડી.' },
  },
  entryApproved: {
    en: { title: '{flat}: let {name} in', body: 'Approved by {by}.' },
    hi: {
      title: '{flat}: {name} को अंदर आने दें',
      body: '{by} ने मंज़ूरी दी।',
    },
    gu: { title: '{flat}: {name} ને અંદર આવવા દો', body: '{by} એ મંજૂરી આપી.' },
  },
  entryDenied: {
    en: { title: "{flat}: don't let {name} in", body: 'Declined by {by}.' },
    hi: {
      title: '{flat}: {name} को अंदर न आने दें',
      body: '{by} ने मना किया।',
    },
    gu: { title: '{flat}: {name} ને અંદર ન આવવા દો', body: '{by} એ ના પાડી.' },
  },
  sosRaised: {
    en: { title: 'SOS from {flat}', body: '{name} needs help now.' },
    hi: { title: '{flat} से SOS', body: '{name} को अभी मदद चाहिए।' },
    gu: { title: '{flat} તરફથી SOS', body: '{name} ને હમણાં મદદ જોઈએ છે.' },
  },
  sosAcknowledged: {
    en: {
      title: 'Security is on the way',
      body: '{name} is coming to {flat}.',
    },
    hi: { title: 'सिक्योरिटी आ रही है', body: '{name} {flat} आ रहे हैं।' },
    gu: { title: 'સિક્યોરિટી આવી રહી છે', body: '{name} {flat} આવી રહ્યા છે.' },
  },
  sosCancelled: {
    en: { title: 'SOS from {flat} cancelled', body: 'It was a false alarm.' },
    hi: { title: '{flat} का SOS रद्द', body: 'यह गलती से भेजा गया था।' },
    gu: { title: '{flat} નું SOS રદ', body: 'તે ભૂલથી મોકલાયું હતું.' },
  },
  sosResolved: {
    en: {
      title: 'SOS from {flat} closed',
      body: 'The alert has been resolved.',
    },
    hi: { title: '{flat} का SOS बंद', body: 'अलर्ट का समाधान हो गया है।' },
    gu: { title: '{flat} નું SOS બંધ', body: 'એલર્ટનું નિરાકરણ થઈ ગયું છે.' },
  },
  paymentReceived: {
    en: { title: 'Payment received', body: '₹{amount} for {flat}. Thank you!' },
    hi: { title: 'पेमेंट मिल गया', body: '{flat} के लिए ₹{amount}। धन्यवाद!' },
    gu: { title: 'પેમેન્ટ મળી ગયું', body: '{flat} માટે ₹{amount}. આભાર!' },
  },
  paymentReversed: {
    en: {
      title: 'Payment reversed',
      body: '₹{amount} for {flat} was taken back, so the bill is due again. Open the app to see why.',
    },
    hi: {
      title: 'पेमेंट वापस हो गया',
      body: '{flat} के ₹{amount} वापस हो गए, इसलिए बिल फिर से बाकी है। कारण देखने के लिए ऐप खोलें।',
    },
    gu: {
      title: 'પેમેન્ટ પાછું ગયું',
      body: '{flat} ના ₹{amount} પાછા ગયા, એટલે બિલ ફરી બાકી છે. કારણ જોવા ઍપ ખોલો.',
    },
  },
  paymentNotFound: {
    en: {
      title: 'Payment not found',
      body: "The office couldn't find ₹{amount} for {flat}. Open the app to see why.",
    },
    hi: {
      title: 'पेमेंट नहीं मिला',
      body: 'ऑफ़िस को {flat} के ₹{amount} नहीं मिले। कारण देखने के लिए ऐप खोलें।',
    },
    gu: {
      title: 'પેમેન્ટ મળ્યું નથી',
      body: 'ઑફિસને {flat} ના ₹{amount} મળ્યા નથી. કારણ જોવા ઍપ ખોલો.',
    },
  },
  duesReminder: {
    en: {
      title: 'Maintenance pending',
      body: '₹{amount} is pending for {flat}. Please pay soon.',
    },
    hi: {
      title: 'मेंटेनेंस बाकी है',
      body: '{flat} के ₹{amount} बाकी हैं। कृपया जल्दी भरें।',
    },
    gu: {
      title: 'મેન્ટેનન્સ બાકી છે',
      body: '{flat} ના ₹{amount} બાકી છે. કૃપા કરી જલ્દી ભરો.',
    },
  },
  bookingConfirmed: {
    en: { title: '{amenity} booked', body: '{days} for {flat}.' },
    hi: { title: '{amenity} बुक हो गया', body: '{flat} के लिए {days}।' },
    gu: { title: '{amenity} બુક થઈ ગયું', body: '{flat} માટે {days}.' },
  },
  bookingCancelled: {
    en: {
      title: '{amenity} booking cancelled',
      body: '{days} for {flat} was cancelled by the society.{reason}',
    },
    hi: {
      title: '{amenity} की बुकिंग रद्द',
      body: '{flat} की {days} की बुकिंग सोसाइटी ने रद्द कर दी।{reason}',
    },
    gu: {
      title: '{amenity} ની બુકિંગ રદ',
      body: '{flat} ની {days} ની બુકિંગ સોસાયટીએ રદ કરી.{reason}',
    },
  },
  bookingCancelledRefund: {
    en: {
      title: '{amenity} booking cancelled',
      body: '{days} for {flat} was cancelled by the society. ₹{refund} will be refunded.{reason}',
    },
    hi: {
      title: '{amenity} की बुकिंग रद्द',
      body: '{flat} की {days} की बुकिंग सोसाइटी ने रद्द कर दी। ₹{refund} लौटाए जाएँगे।{reason}',
    },
    gu: {
      title: '{amenity} ની બુકિંગ રદ',
      body: '{flat} ની {days} ની બુકિંગ સોસાયટીએ રદ કરી. ₹{refund} પાછા અપાશે.{reason}',
    },
  },
  complaintAcknowledged: {
    en: {
      title: 'Your complaint was seen',
      body: 'The society office saw "{title}".{note}',
    },
    hi: {
      title: 'आपकी शिकायत देख ली गई',
      body: 'सोसाइटी ऑफ़िस ने "{title}" देख ली है।{note}',
    },
    gu: {
      title: 'તમારી ફરિયાદ જોવાઈ ગઈ',
      body: 'સોસાયટી ઑફિસે "{title}" જોઈ લીધી છે.{note}',
    },
  },
  complaintInProgress: {
    en: {
      title: 'Work has started on your complaint',
      body: '"{title}" is now being worked on.{note}',
    },
    hi: {
      title: 'आपकी शिकायत पर काम शुरू हो गया',
      body: '"{title}" पर अब काम चल रहा है।{note}',
    },
    gu: {
      title: 'તમારી ફરિયાદ પર કામ શરૂ થયું',
      body: '"{title}" પર હવે કામ ચાલુ છે.{note}',
    },
  },
  complaintResolved: {
    en: {
      title: 'Your complaint was resolved',
      body: '"{title}" is marked resolved. Please confirm it is fixed.{note}',
    },
    hi: {
      title: 'आपकी शिकायत सुलझ गई',
      body: '"{title}" सुलझ गई है। कृपया बताएँ कि ठीक हुई या नहीं।{note}',
    },
    gu: {
      title: 'તમારી ફરિયાદ ઉકેલાઈ ગઈ',
      body: '"{title}" ઉકેલાઈ ગઈ છે. કૃપા કરીને જણાવો કે ઠીક થઈ કે નહીં.{note}',
    },
  },
  test: {
    en: {
      title: 'Notifications work',
      body: "You'll get visitor and SOS alerts on this phone.",
    },
    hi: {
      title: 'नोटिफ़िकेशन चल रहे हैं',
      body: 'इस फ़ोन पर विज़िटर और SOS की सूचना मिलेगी।',
    },
    gu: {
      title: 'નોટિફિકેશન ચાલુ છે',
      body: 'આ ફોન પર મુલાકાતી અને SOS ની જાણ મળશે.',
    },
  },
} satisfies Record<string, Strings>;

export function pushText(
  key: keyof typeof strings,
  values: Record<string, string> = {},
) {
  return (language: Language) => fill(strings[key][language], values);
}
