ABDULLAH COSMETICS — website live karne ka tareeqa
==================================================

Is folder mein:
- index.html ................ poori website (design wahi; ghaltiyan theek)
- netlify/functions/notify.js  order ki emails (Gmail se)
- supabase/schema.sql ....... database ki setup file (ek dafa chalani hai)
- netlify.toml .............. Netlify settings

1) SUPABASE (abdullahcosmetic05s@gmail.com wala account)
   - Project kholein → SQL Editor → New query → schema.sql ka sara text paste → Run.
   - Is se: tables, hifazati rules, tasveeron ki jagah bante hain, aur
     abdullahcosmetic05s@gmail.com ko ADMIN ka darja milta hai (password wala masla).
   - Project Settings → API Keys: Publishable key aur Secret key (Legacy → service_role).

2) GITHUB (abdullah ki email se) → nayi repository → ye saari files upload.

3) NETLIFY ("Sign up with GitHub") → Import from Git → repository chunein → Deploy.
   Environment variables (Manage → Keys and secrets):
     SUPABASE_URL              = https://rimxcdggldtuefrmzajt.supabase.co
     SUPABASE_PUBLISHABLE_KEY  = Publishable key
     SUPABASE_SERVICE_ROLE_KEY = service_role / secret key   (khufia)
     GMAIL_USER                = abdullahcosmetic05s@gmail.com
     GMAIL_APP_PASSWORD        = Google App Password          (khufia)
   Phir Deploys → Trigger deploy.

Admin login: website par "Admin" → abdullahcosmetic05s@gmail.com + Supabase admin password.
Admin → Store settings mein "New order notification email" likh dein.
