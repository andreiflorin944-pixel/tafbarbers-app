# SMS-uri de reclamă prin BulkGate

De ce: Vodafone (și ceilalți operatori) nu permit reclamă trimisă în masă de pe o cartelă personală.
Ofertele pleacă acum de pe numărul comun BulkGate (ex. 1725), iar textul începe cu numele
salonului și se termină cu linkul de WhatsApp al salonului (din Panou → Setări → telefon), ca omul să poată răspunde.

Ce pleacă prin BulkGate: campanii, zi de naștere, „ne e dor de tine”, locuri libere.
Restul (coduri de logare, confirmări, reamintiri, plăți) rămâne pe SMS Advert, de pe telefonul salonului.

Fără cheile de mai jos totul merge ca înainte (nimic nu se schimbă).

## Pași (o singură dată)

1. În BulkGate: Modules & APIs → Create API → „HTTP Simple API”. Notezi „Application ID” și „Application token”.
2. În Terminal:

```
cd ~/tafbarbers-app/backend && npx wrangler secret put BULKGATE_APP_ID
```
Lipești Application ID și apeși Enter.

```
cd ~/tafbarbers-app/backend && npx wrangler secret put BULKGATE_APP_TOKEN
```
Lipești Application token și apeși Enter.

Nu trimite niciodată cheile în chat.

Jurnal: în message_log, SMS-urile trimise prin BulkGate au în coloana error textul „bulkgate”.
