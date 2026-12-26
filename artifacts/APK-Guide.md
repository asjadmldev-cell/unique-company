# Unique Kids Zone — Android app 1.2.0

## Install और login

1. `Unique-Kids-Zone-v1.2.0.apk` फोन पर डाउनलोड करके install करें। जरूरत हो तो file manager/browser को “Install unknown apps” की अनुमति दें। Android 8 या नया चाहिए।
2. फोन में ऐप का नाम **Unique Kids Zone** और आपके ब्रांड का logo दिखेगा। ऐप सीधे https://unique-company.vercel.app के admin portal से जुड़ा है।
3. वेबसाइट वाला admin email और वर्तमान password डालें। अलग mobile account बनाने की जरूरत नहीं है। ऐप में password रखा नहीं गया है; वेबसाइट पर password बदलने के बाद अगली बार वही नया password ऐप में चलेगा।

## Website और mobile का एक ही data

Products, prices, photos, stock, bills, customers और employee access एक ही live database से आते हैं। फोन पर बनाया bill वेबसाइट में दिखेगा; वेबसाइट के बदलाव ऐप में अगली बार page खोलने/refresh करने पर दिखेंगे। Internet जरूरी है।

वेबसाइट का नया UI ऐप दोबारा खोलने पर मिल जाएगा। ऐप पहले से खुला हो तो **More → Website & updates → Refresh app** दबाएँ। कोई अधूरा bill हो तो refresh से पहले उसे पूरा करें। Brand/package या native Android features बदलने पर नया APK update चाहिए हो सकता है।

## Billing और receipt

**Sales → Products → + Add** करें। **Current bill** में customer का नाम/mobile, receipt date और payment भरकर sale complete करें।

- **Download PDF:** branded receipt को फोन में save करें; save होने के बाद **Share** से WhatsApp या दूसरी app चुनें।
- **Print receipt:** Android print screen में printer या **Save as PDF** चुनें।
- Invoice history से पुराने bills भी खोले और निकाले जा सकते हैं। QR https://uniquekidszone.com खोलता है।
- UPI तभी Paid चुनें जब payment वास्तव में प्राप्त हो; transaction reference भरें।

## पुराने 1.0.0 APK से update

नया APK उसी signing key और package ID से बना है, इसलिए पुराना app uninstall किए बिना update किया जा सकता है। यदि पुराने offline app में अलग bills बनाए थे, तो update से पहले **More → Export local backup** करें। पुराने local records अपने-आप वेबसाइट में merge नहीं होते। Backup और पुराना APK सुरक्षित रखें; नया ऐप live website के records दिखाता है।

APK का नाम **Unique Kids Zone** है; “CRM” या “Admin” app name का हिस्सा नहीं है। Android device पर physical installation/printing की जाँच अभी नहीं हुई है।

## नया mobile design

Purple header, rounded screens, रंगीन More menu और **Home · Sales · Products · Bills · More** bottom navigation दिया गया है। Product photo को tap करके खोलें और **+ / −** से zoom करें। Android back button dialog बंद करता है या Home पर लौटाता है।

## Godowns, racks और shelves

- वेबसाइट sidebar या ऐप के **More → Godowns & racks → Add godown** से अपना वास्तविक godown बनाएँ। Unique code जैसे `GD-01` दें। उसका **General area** अपने-आप बनता है।
- Godown खोलें → **Add rack**। Rack खोलकर shelf भी जोड़ सकते हैं। हर godown और rack में उपलब्ध stock दिखता है।
- पुराने stock की location दर्ज नहीं थी, इसलिए वह **Unassigned stock** में है। वहाँ product के **Transfer** से destination godown/rack/shelf और quantity चुनें। कुल quantity नहीं बदलती।
- **Products → Add product** में नाम, कीमत, opening quantity और **Godown / rack** चुनें। **Upload product photo** से PNG/JPEG/WebP (5 MB तक) जोड़ें। Product website और app दोनों में दिखेगा।
- मौजूदा product में नया माल आए तो **Inventory → Add stock** में product, quantity और location चुनें। यह नया stock बढ़ाता है; पुराने माल की जगह बदलने के लिए Transfer इस्तेमाल करें।
- **Sales → Current bill → Dispatch godown** से godown चुनें। उसी godown से माल निकलेगा; वहाँ पर्याप्त stock न हो तो bill save नहीं होगा। “All locations · automatic” चुनने पर सभी locations से stock लिया जा सकता है।
- Returns और cancelled bills का stock **Unassigned** में आता है; जाँचकर सही godown में transfer करें।

## Verification

Isolated database/browser tests में stock conservation, concurrent transfer protection, permissions, photo upload, shared data, godown billing, receipt और 320/390/430/768 px layouts जाँचे गए हैं। Release APK signed और package verified है। Physical Android phone पर installation, file picker और printer का परीक्षण अभी बाकी है।
