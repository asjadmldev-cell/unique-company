# Unique Kids Zone Admin — Android app

## शुरू कैसे करें

1. `Unique-Kids-Zone-Admin-v1.0.0.apk` Android फोन पर भेजकर खोलें। जरूरत पड़ने पर उसी file manager/browser को **Install unknown apps** की अनुमति दें।
2. **UKZ Admin** खोलें। पहली बार अपना नाम, admin email और कम-से-कम 8 characters का password बनाएँ। यह फोन का अलग admin login है; कोई password APK में पहले से नहीं रखा गया है।
3. **New bill → Products** में `+ Add` दबाएँ। **Current bill** tab में customer नाम/mobile, payment और receipt date भरें। Complete sale के बाद receipt खुलेगी।
4. **Save PDF / Print** में Android का **Save as PDF** चुनें या उपलब्ध printer चुनें। WhatsApp में PDF/card attach करके Send स्वयं दबाएँ।

## अभी क्या शामिल है

- आपके catalogue के **102 products**, उनकी photos, अलग-अलग **₹300–₹805** prices और export के समय वाला available stock। Prices user-requested test values हैं; stock में CRM पर हो चुकी sales की कटौती शामिल है।
- Admin dashboard, product edit/add/photo upload, stock addition, customer/family profiles, birthdays, cash/UPI/credit billing, invoice history और branded receipts।
- Team profiles, planned permissions और task assignment। Local team profiles server पर employee logins नहीं बनाते; APK केवल admin के लिए है।
- WhatsApp message/card preparation और manual handoff। App खुला रहने पर due greetings तैयार होते हैं; बंद app से automatic sending/background reminders नहीं होते।
- **More → Export local backup / Restore local backup**। Backup JSON में billing/customer data होता है; उसे निजी स्थान पर रखें। Login password backup में नहीं है; restore पर वर्तमान local login रहता है।

## Data कहाँ रहेगा

पहले इस्तेमाल में यह **on-device workspace** है। Bills, customers और stock changes इसी फोन पर सेव होते हैं। App को बंद करके दोबारा खोलने पर saved records रहते हैं। Unfinished bill सेव नहीं होता। App uninstall करने या उसके data clear करने से local records हट जाते हैं; नियमित backup export करें।

APK में केवल product catalogue और business receipt details शामिल हैं। Mac के passwords, session secrets, customers और invoices bundle नहीं किए गए हैं।

## Server बाद में जोड़ना

**More → Server connection** खोलें, updated CRM का HTTPS address डालें और **Check & connect** दबाएँ। उसी Wi-Fi पर Mac का local address भी इस्तेमाल किया जा सकता है, अगर CRM network पर सुन रहा हो और Mac चालू हो।

Connected mode में अपना **server वाला admin login** इस्तेमाल करें। Employee accounts server-side भी blocked हैं। **Use on-device** से local workspace में लौट सकते हैं।

**Local और server data अलग हैं। Server connect करने से local records अपने-आप upload, import या sync नहीं होते।** Server migration/merge अलग काम है; पहले local backup रखें। JSON restore अभी इस mobile workspace के लिए है, PostgreSQL server import के लिए नहीं।

Android 8.0 या नया आवश्यक है। PDF के लिए Android Print Service/Save as PDF और external sharing के लिए संबंधित app उपलब्ध होना चाहिए।
