#!/bin/bash
# Test local de l'API avec SQLite (aucune base MySQL nécessaire)
set -e
D=$(cd "$(dirname "$0")" && pwd)
T=$(mktemp -d)
cat > $T/config.php <<EOF
<?php return ['dsn'=>'sqlite:$T/t.db','db_user'=>null,'db_pass'=>null,
'api_tokens'=>['0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'],
'upload_dir'=>'$T/up','max_upload_mb'=>5,'collections'=>['clients','vehicles','settings']];
EOF
php -r '$p=new PDO("sqlite:".$argv[2]);$p->exec(file_get_contents($argv[1]));' "$D/schema-sqlite.sql" $T/t.db
cat > $T/router.php <<'EOF'
<?php $u = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
$_GET['p'] = preg_replace('#^/api/#', '', $u); require getenv('API_DIR') . '/index.php';
EOF
WAYS_CONFIG=$T/config.php API_DIR="$D/../api" php -d error_reporting=E_ALL -d display_errors=0 -d log_errors=1 -S 127.0.0.1:8765 $T/router.php >$T/log 2>&1 &
PID=$!; trap "kill $PID; [ -n \"\$TEST_PHP_LOG\" ] && cp $T/log \"\$TEST_PHP_LOG\"; pkill -f \"php -S 127.0.0.1:8771 $D\" 2>/dev/null; rm -rf $T" EXIT; sleep 1
K='Authorization: Bearer 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
U=http://127.0.0.1:8765/api
c() { echo "> $*"; curl -s "$@"; echo; }
c $U/health
c $U/docs/clients
c -H "$K" -X PUT -d '{"name":"Liège Airport","lang":"FR","address":{"city":"Grâce-Hollogne","zip":"4460"}}' $U/docs/clients/c-001
c -H "$K" -X PATCH -d '{"lang":"EN","address":{"zip":"4460B"}}' $U/docs/clients/c-001
c -H "$K" $U/docs/clients/c-001
c -H "$K" -X PUT -d '{"plate":"1-VXT-482","wid":"012"}' $U/docs/vehicles/v-012
c -H "$K" "$U/changes?since=1&colls=clients,vehicles"
c -H "$K" -X DELETE $U/docs/vehicles/v-012
c -H "$K" "$U/changes?since=3"
c -H "$K" -X POST -d '{"clients":[{"id":"c-002","name":"Air Liquide"}],"settings":{"company":{"name":"Station Test"}}}' $U/import
c -H "$K" -X POST -H 'X-HTTP-Method-Override: PATCH' -d '{"vat":"BE0000000000"}' $U/docs/settings/company
c -H "$K" $U/docs/settings/company
c -H "$K" $U/docs/bottles
c -H "$K" -X PUT -d '{}' "$U/docs/clients/bad%20id"
echo '%PDF-1.4 test' > $T/cert.pdf
R=$(curl -s -H "$K" -F "file=@$T/cert.pdf" $U/files); echo "> upload: $R"
FID=$(echo $R | php -r 'echo json_decode(stream_get_contents(STDIN))->id;')
c -i "$U/files/$FID?token=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" | grep -E "HTTP|Content-Type|PDF"
# migration : un fichier garde son identifiant d'origine (2e envoi = déjà présent)
c -H "$K" -F "id=0123456789abcdef0123456789abcdef" -F "file=@$T/cert.pdf" $U/files
c -H "$K" -F "id=0123456789abcdef0123456789abcdef" -F "file=@$T/cert.pdf" $U/files
c -H "$K" -X PUT -d '{"lat":50.6,"lon":5.4}' $U/docs/vehPos/v-012
c -H "$K" -X POST -d '{"clients":["c-002","inconnu"]}' $U/delete
# --- connexion par code : configuration minimale puis code maître ---
c $U/auth/status
php -r '$p=new PDO("sqlite:".$argv[1]);
$p->exec("CREATE TABLE IF NOT EXISTS ways_kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
$p->exec("CREATE TABLE IF NOT EXISTS ways_users (id TEXT PRIMARY KEY, name TEXT, email TEXT, role TEXT, active INTEGER, created_at INTEGER)");
foreach (["smtp_host"=>"127.0.0.1","smtp_port"=>"1","smtp_user"=>"noreply@example.test","smtp_pass"=>"x","master_hash"=>password_hash("12345678",PASSWORD_DEFAULT)] as $k=>$v) $p->prepare("INSERT INTO ways_kv VALUES (?,?)")->execute([$k,$v]);
$p->exec("INSERT INTO ways_users VALUES (\"u1\",\"Élise Dupont\",\"elise@example.test\",\"admin\",1,0)");' $T/t.db
c $U/auth/status
c -X POST -d '{"name":"elise dupont"}' $U/auth/request
c -X POST -d '{"name":"Inconnu"}' $U/auth/request
c -X POST -d '{"name":"Elise Dupont","code":"00000000"}' $U/auth/verify
# connexion complète : code (e-mail ou maître) puis second facteur (activé à la volée pour admin/bureau) ; secret gardé dans $T/tfa-<nom>
jget() { php -r '$d=json_decode(stream_get_contents(STDIN),true); echo $d[$argv[1]] ?? "";' "$1"; }
login() { local R K2 SEC N; N=$(echo "$1" | tr 'A-Z ' 'a-z_'); R=$(curl -s -X POST -d "{\"name\":\"$1\",\"code\":\"${2:-12345678}\"}" $U/auth/verify)
  if [ -n "$(echo "$R" | jget token)" ]; then echo "$R" | jget token; return; fi
  K2=$(echo "$R" | jget ticket); SEC=$(echo "$R" | jget secret); [ -n "$SEC" ] && echo "$SEC" > $T/tfa-$N; SEC=$(cat $T/tfa-$N 2>/dev/null)
  curl -s -X POST -d "{\"ticket\":\"$K2\",\"code\":\"$(php $D/totp.php $SEC)\"}" $U/auth/2fa | jget token; }
R=$(curl -s -X POST -d '{"name":"elise  DUPONT","code":"1234 5678"}' $U/auth/verify)
echo "> étape 2 : $R" | cut -c1-160
echo "$R" | grep -q '"tfa":"enroll"' && echo "  ok : admin doit activer le second facteur" || { echo "ROLE ECHEC : pas d'activation 2FA"; exit 1; }
no2() { if echo "$2" | grep -q -- "$3"; then echo "ROLE ECHEC : $1 → $2"; exit 1; else echo "  ok : $1"; fi; }
no2 "pas de session avant le second facteur" "$R" '"token"'
SEC=$(echo "$R" | jget secret); TK=$(echo "$R" | jget ticket); echo "$SEC" > $T/tfa-elise_dupont
R2=$(curl -s -X POST -d "{\"ticket\":\"$TK\",\"code\":\"000000\"}" $U/auth/2fa); echo "$R2" | grep -q 'incorrect' && echo "  ok : mauvais code 2FA refusé" || { echo "ROLE ECHEC 2FA faux : $R2"; exit 1; }
R2=$(curl -s -X POST -d "{\"ticket\":\"$TK\",\"code\":\"$(php $D/totp.php $SEC)\"}" $U/auth/2fa)
echo "$R2" | grep -q '"recovery":\[' && echo "  ok : codes de secours donnés à l'activation" || { echo "ROLE ECHEC 2FA : $R2"; exit 1; }
REC=$(echo "$R2" | php -r 'echo json_decode(stream_get_contents(STDIN),true)["recovery"][0];')
S=$(echo "$R2" | jget token)
[ ${#S} -eq 64 ] && echo "> session ok" || { echo "SESSION ECHEC"; exit 1; }
c -H "Authorization: Bearer $S" $U/auth/me
c -H "Authorization: Bearer $S" -X PUT -d '{"name":"Marc Terrain","email":"marc@example.test","role":"terrain"}' $U/auth/users/u2
c -H "Authorization: Bearer $S" $U/auth/users
c -H "Authorization: Bearer $S" $U/docs/clients
# --- droits par rôle (appliqués par le serveur) ---
ok() { if echo "$2" | grep -q -- "$3"; then echo "  ok : $1"; else echo "ROLE ECHEC : $1 → $2"; grep -ai "fatal\|warning" $T/log | tail -3; exit 1; fi; }
# site 100 % anglais : aucun texte français sans traduction (interface et messages d'erreur de l'API)
ok "English only: no untranslated French text" "$(node "$(dirname "$0")/i18n-check.js" 2>&1)" "^0 untranslated"
ok "scripts: no syntax error, no global name declared twice" "$(node "$(dirname "$0")/js-check.js" 2>&1)" "^0 script problem"
ok "missions: current step highlighted (local times of each airport)" "$(node "$(dirname "$0")/mission-now.js" 2>&1)" "^0 mission step problem"
no() { if echo "$2" | grep -q -- "$3"; then echo "ROLE ECHEC : $1 → $2"; exit 1; else echo "  ok : $1"; fi; }
curl -s -H "$K" -X PUT -d '{"name":"Azote B50","price":42}' $U/docs/products/p1 >/dev/null
curl -s -H "$K" -X PUT -d '{"name":"PFSC (Transit 767)","kind":"forfait","price":2735}' $U/docs/products/p2 >/dev/null
curl -s -H "$K" -X PUT -d '{"name":"Station Test","vat":"BE0000000000","stationCode":"TLV"}' $U/docs/settings/company >/dev/null
c -H "Authorization: Bearer $S" -X PUT -d '{"name":"Bea Bureau","email":"bea@example.test","role":"bureau"}' $U/auth/users/u3
TT=$(login "marc terrain")
BB=$(login "Bea Bureau")
[ ${#TT} -eq 64 ] && [ ${#BB} -eq 64 ] || { echo "SESSIONS ROLES ECHEC"; exit 1; }
HT="Authorization: Bearer $TT"; B="Authorization: Bearer $BB"
echo "> terrain"
ok "produits invisibles" "$(curl -s -H "$HT" $U/docs/products)" '"docs":\[\]'
ok "clients en lecture seule" "$(curl -s -H "$HT" -X PUT -d '{"name":"X"}' $U/docs/clients/c-009)" 'rôle'
ok "paramètres en lecture seule" "$(curl -s -H "$HT" -X PUT -d '{"name":"Pirate","stationCode":"XXX"}' $U/docs/settings/company)" 'rôle'
R=$(curl -s -H "$K" $U/docs/settings/company); ok "nom conservé" "$R" 'Station Test'; ok "code station conservé" "$R" '"stationCode":"TLV"'
ok "documents administratifs invisibles" "$(curl -s -H "$HT" $U/docs/adminDocs)" '"docs":\[\]'
ok "véhicules modifiables" "$(curl -s -H "$HT" -X PUT -d '{"plate":"1-TER-001"}' $U/docs/vehicles/v-t1)" '"ok":true'
ok "export refusé" "$(curl -s -H "$HT" $U/export)" 'rôle'
ok "import refusé" "$(curl -s -H "$HT" -X POST -d '{"clients":{}}' $U/import)" 'administrateur'
R=$(curl -s -H "$HT" "$U/changes?since=0"); no "changements sans produits" "$R" 'Azote B50'
curl -s -H "$K" -X PUT -d '{"plate":"1-ABC-123","km":180000}' $U/docs/vehicles/v-1 >/dev/null
curl -s -H "$K" -X PUT -d '{"plate":"2-XYZ-999"}' $U/docs/vehicles/v-2 >/dev/null
A="Authorization: Bearer $S"
ok "modules retirés : collection inconnue" "$(curl -s -H "$A" $U/docs/docs)" 'Collection inconnue'
ok "modules retirés : route inconnue" "$(curl -s -H "$A" $U/webfleet/status)" '404\|inconnu\|introuvable\|Not found\|not found'
echo "> personnel"
curl -s -H "$K" -X PUT -d '{"name":"Marc Terrain","email":"Marc@Example.test","function":"mechanic","phone":"+972 50 111","licences":[{"cat":"B1","number":"IL.66.123"}],"ratings":{"B767":"E"},"docs":[{"id":"x1","type":"passport","number":"P123456"}]}' $U/docs/staff/s1 >/dev/null
curl -s -H "$K" -X PUT -d '{"name":"Autre Personne","email":"autre@example.test","function":"engineer","phone":"+972 50 999","licences":[{"cat":"B2","number":"IL.66.999","expires":"2027-01-01"}],"ratings":{"B777":"E+I"},"docs":[{"id":"x2","type":"visa","number":"V999"}],"notes":"privé"}' $U/docs/staff/s2 >/dev/null
ok "terrain : sa propre fiche en entier" "$(curl -s -H "$HT" $U/docs/staff/s1)" 'P123456'
R=$(curl -s -H "$HT" $U/docs/staff/s2); ok "terrain : collègue visible" "$R" 'Autre Personne'; ok "terrain : licence et qualification du collègue" "$R" '"cat":"B2"'; ok "terrain : qualification visible" "$R" 'E+I'
no "terrain : n° de licence masqué" "$R" 'IL.66.999'; no "terrain : documents masqués" "$R" 'V999'; no "terrain : téléphone masqué" "$R" '972 50 999'; no "terrain : notes masquées" "$R" 'privé'
no "terrain : liste sans documents des autres" "$(curl -s -H "$HT" $U/docs/staff)" 'V999'
no "terrain : changements sans documents des autres" "$(curl -s -H "$HT" "$U/changes?since=0&colls=staff")" 'V999'
ok "terrain : personnel en lecture seule" "$(curl -s -H "$HT" -X PATCH -d '{"name":"X"}' $U/docs/staff/s1)" 'managed by Headquarters'
ok "bureau : fiche complète" "$(curl -s -H "$B" $U/docs/staff/s2)" 'V999'
ok "bureau : personnel en lecture seule" "$(curl -s -H "$B" -X PATCH -d '{"name":"X"}' $U/docs/staff/s2)" 'managed by Headquarters'
ok "administrateur : ajoute un document" "$(curl -s -H "$A" -X PATCH -d '{"docs":[{"id":"x2","type":"visa","number":"V999"},{"id":"x3","type":"ramp","name":"TLV","expires":"2027-02-01"}]}' $U/docs/staff/s2)" '"ok":true'
echo "> roster"
ok "bureau : roster enregistré" "$(curl -s -H "$B" -X PUT -d '{"staffId":"s1","month":"2026-11","days":{"1":{"c":"D","note":"note-bureau"},"2":{"c":"C","start":"06:00","end":"18:00"}}}' $U/docs/roster/s1_2026-11)" '"ok":true'
R=$(curl -s -H "$HT" $U/docs/roster/s1_2026-11); ok "terrain : roster visible" "$R" '"c":"D"'; no "terrain : remarques du bureau masquées" "$R" 'note-bureau'
no "terrain : changements sans remarques" "$(curl -s -H "$HT" "$U/changes?since=0&colls=roster")" 'note-bureau'
ok "terrain : roster en lecture seule" "$(curl -s -H "$HT" -X PUT -d '{"staffId":"s1","month":"2026-11","days":{}}' $U/docs/roster/s1_2026-11)" 'rôle'
ok "bureau : remarque visible" "$(curl -s -H "$B" $U/docs/roster/s1_2026-11)" 'note-bureau'
ok "historique : roster nommé" "$(curl -s -H "$A" "$U/log?coll=roster")" 'Roster 2026-11 Marc Terrain'
echo "> shifts et handover"
ok "terrain : saisit un avion" "$(curl -s -H "$HT" -X PUT -d '{"ho":"2026-11-19-day","kind":"visit","reg":"9H-ABC","acType":"B767","crs":["s2"],"done":"Transit OK"}' $U/docs/shiftItems/v1)" '"ok":true'
ok "terrain : coche le Station Control" "$(curl -s -H "$HT" -X PUT -d '{"date":"2026-11-19","shift":"day","checks":{"Outillage":{"by":"Marc"}}}' $U/docs/handovers/2026-11-19-day)" '"ok":true'
ok "terrain : ne supprime pas un shift" "$(curl -s -H "$HT" -X DELETE $U/docs/handovers/2026-11-19-day)" 'rôle'
curl -s -H "$HT" -X PATCH -d '{"in":{"by":"Autre Personne","at":"2026-11-19T20:05:00Z"}}' $U/docs/handovers/2026-11-19-day >/dev/null
ok "shift repris : avion verrouillé pour le terrain" "$(curl -s -H "$HT" -X PATCH -d '{"done":"x"}' $U/docs/shiftItems/v1)" 'clôturé'
ok "shift repris : nouvel avion refusé au terrain" "$(curl -s -H "$HT" -X PUT -d '{"ho":"2026-11-19-day","kind":"visit","reg":"OO-X"}' $U/docs/shiftItems/v2)" 'clôturé'
ok "shift repris : fiche du shift verrouillée" "$(curl -s -H "$HT" -X PATCH -d '{"checkNote":"x"}' $U/docs/handovers/2026-11-19-day)" 'clôturé'
ok "shift repris : le bureau corrige encore" "$(curl -s -H "$B" -X PATCH -d '{"done":"Transit OK, roue changée"}' $U/docs/shiftItems/v1)" '"ok":true'
ok "historique : shift nommé" "$(curl -s -H "$A" "$U/log?coll=shiftItems")" 'Avion 9H-ABC'
echo "> shift remis : verrouillé, réactivation par le Station Lead"
curl -s -H "$HT" -X PUT -d '{"ho":"2026-11-20-day","kind":"visit","reg":"9H-LCK"}' $U/docs/shiftItems/vl >/dev/null
curl -s -H "$HT" -X PUT -d '{"date":"2026-11-20","shift":"day","out":{"by":"Marc","at":"2026-11-20T18:00:00Z"}}' $U/docs/handovers/2026-11-20-day >/dev/null
ok "shift remis : fiche verrouillée (terrain)" "$(curl -s -H "$HT" -X PATCH -d '{"checkNote":"x"}' $U/docs/handovers/2026-11-20-day)" 'verrouillé'
ok "shift remis : avion verrouillé (bureau aussi)" "$(curl -s -H "$B" -X PATCH -d '{"done":"x"}' $U/docs/shiftItems/vl)" 'verrouillé'
ok "shift remis : nouvelle ligne refusée" "$(curl -s -H "$B" -X PUT -d '{"ho":"2026-11-20-day","kind":"visit","reg":"OO-Y"}' $U/docs/shiftItems/vl2)" 'verrouillé'
ok "shift remis : mise à jour FR24 permise" "$(curl -s -H "$HT" -X PATCH -d '{"fr24":{"at":"2026-11-20T18:10:00Z"}}' $U/docs/shiftItems/vl)" '"ok":true'
ok "shift remis : un mécano ne réactive pas" "$(curl -s -H "$HT" -X PATCH -d '{"reopen":{"by":"Marc","at":"2026-11-20T18:20:00Z"}}' $U/docs/handovers/2026-11-20-day)" 'Station Lead'
ok "shift remis : un foreman non autorisé ne réactive pas" "$(curl -s -H "$A" -X PATCH -d '{"function":"foreman"}' $U/docs/staff/s1 >/dev/null; curl -s -H "$HT" -X PATCH -d '{"reopen":{"by":"Marc","at":"2026-11-20T18:20:00Z"}}' $U/docs/handovers/2026-11-20-day)" 'Station Lead'
curl -s -H "$A" -X PATCH -d '{"function":"lead"}' $U/docs/staff/s1 >/dev/null
ok "Station Lead : autorise les foremen (ses paramètres)" "$(curl -s -H "$HT" -X PATCH -d '{"reopenForemen":true}' $U/docs/settings/company)" '"ok":true'
ok "Station Lead : règle les Standard jobs" "$(curl -s -H "$HT" -X PATCH -d '{"jobTypes":[{"id":"daily-inspection","name":"Daily Inspection","hours":"1.5","incl":"1","price":"300","currency":"EUR","prices":[]}]}' $U/docs/settings/company)" '"ok":true'
ok "Station Lead : rien d'autre dans les paramètres" "$(curl -s -H "$HT" -X PATCH -d '{"stationCode":"XXX"}' $U/docs/settings/company)" 'rôle'
curl -s -H "$A" -X PATCH -d '{"function":"foreman"}' $U/docs/staff/s1 >/dev/null
ok "foreman autorisé : réactive le shift" "$(curl -s -H "$HT" -X PATCH -d '{"reopen":{"by":"Marc","at":"2026-11-20T18:20:00Z"}}' $U/docs/handovers/2026-11-20-day)" '"ok":true'
ok "shift réactivé : modification permise" "$(curl -s -H "$HT" -X PATCH -d '{"done":"corrigé"}' $U/docs/shiftItems/vl)" '"ok":true'
ok "historique : réactivation tracée" "$(curl -s -H "$A" "$U/log?coll=handovers")" 'reopen'
curl -s -H "$A" -X PATCH -d '{"function":"mechanic"}' $U/docs/staff/s1 >/dev/null; curl -s -H "$A" -X PATCH -d '{"reopenForemen":false}' $U/docs/settings/company >/dev/null
echo "> droit Administrateur système (en plus de la fonction)"
ok "bureau : n'octroie pas le droit Administrateur système" "$(curl -s -H "$B" -X PATCH -d '{"sysAdmin":true}' $U/docs/staff/s1)" 'managed by Headquarters'
ok "admin : octroie le droit Administrateur système" "$(curl -s -H "$A" -X PATCH -d '{"sysAdmin":true}' $U/docs/staff/s1)" '"ok":true'
R=$(curl -s -H "$HT" $U/auth/me); ok "sans double authentification : droit en attente" "$R" '"sysAdminPending":true'; ok "sans double authentification : rôle inchangé" "$R" '"role":"terrain"'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["tfa:u2",json_encode(["on"=>true,"secret"=>"JBSWY3DPEHPK3PXP"])]);' $T/t.db
R=$(curl -s -H "$HT" $U/auth/me); ok "avec double authentification : administrateur" "$R" '"role":"admin"'; ok "fonction gardée (rôle de base)" "$R" '"baseRole":"terrain"'
ok "administrateur système : modifie les paramètres" "$(curl -s -H "$HT" -X PATCH -d '{"stationName":"Tel Aviv"}' $U/docs/settings/company)" '"ok":true'
ok "bureau : ne change pas l'e-mail d'un administrateur système" "$(curl -s -H "$B" -X PATCH -d '{"email":"bea@example.test"}' $U/docs/staff/s1)" 'managed by Headquarters'
curl -s -H "$A" -X PATCH -d '{"sysAdmin":false}' $U/docs/staff/s1 >/dev/null
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("DELETE FROM ways_kv WHERE k = ?")->execute(["tfa:u2"]);' $T/t.db
ok "bureau : n'octroie pas la fonction Headquarters" "$(curl -s -H "$B" -X PATCH -d '{"function":"hq"}' $U/docs/staff/s1)" 'managed by Headquarters'
ok "admin : octroie la fonction Headquarters" "$(curl -s -H "$A" -X PATCH -d '{"function":"hq"}' $U/docs/staff/s1)" '"ok":true'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["tfa:u2",json_encode(["on"=>true,"secret"=>"JBSWY3DPEHPK3PXP"])]);' $T/t.db
R=$(curl -s -H "$HT" $U/auth/me); ok "Headquarters : droits administrateur" "$R" '"role":"admin"'; ok "Headquarters : signalé" "$R" '"hq":true'
ok "Headquarters : saisit une échéance de la station" "$(curl -s -H "$HT" -X PUT -d '{"title":"Agrément CAAI","cat":"approval","expires":"2027-03-01"}' $U/docs/expiries/ex1)" '"ok":true'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("DELETE FROM ways_kv WHERE k = ?")->execute(["tfa:u2"]);' $T/t.db
curl -s -H "$A" -X PATCH -d '{"function":"mechanic"}' $U/docs/staff/s1 >/dev/null
ok "terrain : ne modifie pas les échéances de la station" "$(curl -s -H "$HT" -X PATCH -d '{"title":"x"}' $U/docs/expiries/ex1)" 'rôle'
ok "bureau : ajoute un formulaire" "$(curl -s -H "$B" -X PUT -d '{"no":"CT-F-001","title":"Occurrence report","url":"https://example.sharepoint.com/f.pdf"}' $U/docs/forms/fm1)" '"ok":true'
ok "terrain : lit les formulaires" "$(curl -s -H "$HT" $U/docs/forms/fm1)" 'Occurrence report'
ok "terrain : ne modifie pas un formulaire" "$(curl -s -H "$HT" -X PATCH -d '{"title":"x"}' $U/docs/forms/fm1)" 'rôle'
ok "droit retiré : de nouveau terrain" "$(curl -s -H "$HT" $U/auth/me)" '"role":"terrain"'
echo "> tâches encodées par Huginn"
curl -s -H "$B" -X PUT -d '{"kind":"visit","ho":"2026-11-25-day","reg":"OO-ACE","tasks":[{"id":"k1","text":"ATC check","ai":{"by":"Huginn"}}]}' $U/docs/shiftItems/vai >/dev/null
ok "remise refusée : tâche Huginn non vérifiée" "$(curl -s -H "$B" -X PUT -d '{"date":"2026-11-25","shift":"day","out":{"by":"Bea","at":"2026-11-25T18:00:00Z"}}' $U/docs/handovers/2026-11-25-day)" 'Huginn'
curl -s -H "$B" -X PATCH -d '{"tasks":[{"id":"k1","text":"ATC check","ai":{"by":"Huginn"}},{"id":"k2","sp":true,"text":"Standby","ai":{"by":"Huginn"},"spDone":{"by":"Huginn"}}]}' $U/docs/shiftItems/vai >/dev/null
ok "remise refusée : tâche spéciale cochée Done par Huginn lui-même" "$(curl -s -H "$B" -X PUT -d '{"date":"2026-11-25","shift":"day","out":{"by":"Bea","at":"2026-11-25T18:00:00Z"}}' $U/docs/handovers/2026-11-25-day)" 'Huginn'
curl -s -H "$B" -X PATCH -d '{"tasks":[{"id":"k1","text":"ATC check","ai":{"by":"Huginn"},"ok":{"by":"Bea","at":"2026-11-25T17:00:00Z"}},{"id":"k2","sp":true,"text":"Standby","ai":{"by":"Muninn"},"spDone":{"by":"Bea"}}]}' $U/docs/shiftItems/vai >/dev/null
ok "remise acceptée après vérification" "$(curl -s -H "$B" -X PUT -d '{"date":"2026-11-25","shift":"day","out":{"by":"Bea","at":"2026-11-25T18:00:00Z"}}' $U/docs/handovers/2026-11-25-day)" '"ok":true'
echo "> contacts de la station"
ok "bureau : ajoute un contact" "$(curl -s -H "$B" -X PUT -d '{"cat":"emergency","org":"Airport fire","phone":"+972 3 000"}' $U/docs/contacts/ct1)" '"ok":true'
ok "terrain : lit les contacts" "$(curl -s -H "$HT" $U/docs/contacts/ct1)" 'Airport fire'
ok "terrain : ne modifie pas un contact" "$(curl -s -H "$HT" -X PATCH -d '{"phone":"1"}' $U/docs/contacts/ct1)" 'rôle'
curl -s -H "$A" -X PATCH -d '{"function":"lead"}' $U/docs/staff/s1 >/dev/null
ok "Station Lead : modifie un contact" "$(curl -s -H "$HT" -X PATCH -d '{"phone":"+972 3 111"}' $U/docs/contacts/ct1)" '"ok":true'
ok "Station Lead : en-tête du formulaire" "$(curl -s -H "$HT" -X PUT -d '{"kind":"form","no":"CT-F-020","rev":"1"}' $U/docs/contacts/form)" '"ok":true'
ok "Station Lead : ne supprime pas un contact" "$(curl -s -H "$HT" -X DELETE $U/docs/contacts/ct1)" 'rôle'
curl -s -H "$A" -X PATCH -d '{"function":"mechanic"}' $U/docs/staff/s1 >/dev/null
ok "historique : contact tracé" "$(curl -s -H "$A" "$U/log?coll=contacts")" 'Contact Airport fire'
echo "> station needs et situations ouvertes"
ok "terrain : demande un besoin" "$(curl -s -H "$HT" -X PUT -d '{"title":"Gants nitrile","cat":"consumable","status":"asked"}' $U/docs/needs/nd1)" '"ok":true'
ok "terrain : n'approuve pas un besoin" "$(curl -s -H "$HT" -X PATCH -d '{"status":"approved"}' $U/docs/needs/nd1)" 'Station Lead'
ok "terrain : ne crée pas un besoin déjà approuvé" "$(curl -s -H "$HT" -X PUT -d '{"title":"X","status":"approved"}' $U/docs/needs/nd2)" 'Station Lead'
ok "terrain : ne supprime pas un besoin" "$(curl -s -H "$HT" -X DELETE $U/docs/needs/nd1)" 'rôle'
curl -s -H "$A" -X PATCH -d '{"function":"lead"}' $U/docs/staff/s1 >/dev/null
ok "Station Lead : approuve" "$(curl -s -H "$HT" -X PATCH -d '{"status":"approved"}' $U/docs/needs/nd1)" '"ok":true'
curl -s -H "$A" -X PATCH -d '{"function":"mechanic"}' $U/docs/staff/s1 >/dev/null
ok "bureau : commande" "$(curl -s -H "$B" -X PATCH -d '{"status":"ordered"}' $U/docs/needs/nd1)" '"ok":true'
ok "terrain : marque reçu un besoin commandé" "$(curl -s -H "$HT" -X PATCH -d '{"status":"received"}' $U/docs/needs/nd1)" '"ok":true'
ok "historique : besoin tracé" "$(curl -s -H "$A" "$U/log?coll=needs")" 'Gants nitrile'
ok "terrain : ouvre une situation (outil prêté)" "$(curl -s -H "$HT" -X PUT -d '{"kind":"toolLoan","title":"Clé prêtée","party":"El Al","status":"open","showInShift":true}' $U/docs/situations/si1)" '"ok":true'
ok "terrain : masque la situation du shift" "$(curl -s -H "$HT" -X PATCH -d '{"showInShift":false}' $U/docs/situations/si1)" '"ok":true'
ok "terrain : clôture la situation" "$(curl -s -H "$HT" -X PATCH -d '{"status":"closed"}' $U/docs/situations/si1)" '"ok":true'
ok "terrain : ne supprime pas une situation" "$(curl -s -H "$HT" -X DELETE $U/docs/situations/si1)" 'rôle'
ok "bureau : supprime une situation" "$(curl -s -H "$B" -X DELETE $U/docs/situations/si1)" '"ok":true'
echo "> consignes du Station Lead"
ok "terrain : ne publie pas de consigne" "$(curl -s -H "$HT" -X PUT -d '{"title":"X","body":"y"}' $U/docs/instructions/in1)" 'Station Lead'
curl -s -H "$A" -X PATCH -d '{"function":"lead"}' $U/docs/staff/s1 >/dev/null
ok "Station Lead : publie une consigne" "$(curl -s -H "$HT" -X PUT -d '{"title":"Gilets obligatoires","body":"Sur la piste, toujours.","acks":{}}' $U/docs/instructions/in1)" '"ok":true'
curl -s -H "$A" -X PATCH -d '{"function":"mechanic"}' $U/docs/staff/s1 >/dev/null
ok "terrain : signe pour soi" "$(curl -s -H "$HT" -X PATCH -d '{"acks":{"s1":{"at":"2026-11-20T09:00:00Z","name":"Marc"}}}' $U/docs/instructions/in1)" '"ok":true'
ok "terrain : ne signe pas pour un autre" "$(curl -s -H "$HT" -X PATCH -d '{"acks":{"s2":{"at":"2026-11-20T09:00:00Z","name":"Autre"}}}' $U/docs/instructions/in1)" 'vous-même'
ok "terrain : ne change pas sa signature" "$(curl -s -H "$HT" -X PATCH -d '{"acks":{"s1":{"at":"2026-11-21T09:00:00Z","name":"Marc"}}}' $U/docs/instructions/in1)" 'vous-même'
ok "terrain : ne modifie pas la consigne" "$(curl -s -H "$HT" -X PATCH -d '{"body":"autre"}' $U/docs/instructions/in1)" 'Station Lead'
ok "historique : signature tracée" "$(curl -s -H "$A" "$U/log?coll=instructions")" 'acks'
echo "> formation à la station"
ok "la personne formée ne valide pas sa formation" "$(curl -s -H "$HT" -X PUT -d '{"staffId":"s1","items":{"Badge":{"at":"2026-11-20T09:00:00Z","by":"s1","name":"Marc"}}}' $U/docs/induction/s1)" 'formateur'
ok "formateur : valide un point pour un collègue" "$(curl -s -H "$HT" -X PUT -d '{"staffId":"s2","items":{"Badge":{"at":"2026-11-20T09:00:00Z","by":"s1","name":"Marc"}}}' $U/docs/induction/s2)" '"ok":true'
ok "formateur : pas au nom d'un autre" "$(curl -s -H "$HT" -X PATCH -d '{"items":{"Piste":{"at":"2026-11-20T09:00:00Z","by":"s9","name":"X"}}}' $U/docs/induction/s2)" 'votre nom'
ok "point validé : non modifiable" "$(curl -s -H "$HT" -X PATCH -d '{"items":{"Badge":{"at":"2026-11-21T09:00:00Z","by":"s1","name":"Marc"}}}' $U/docs/induction/s2)" 'ne se modifie pas'
ok "formateur : signe la formation" "$(curl -s -H "$HT" -X PATCH -d '{"signed":{"at":"2026-11-20T10:00:00Z","by":"s1","name":"Marc"}}' $U/docs/induction/s2)" '"ok":true'
ok "formation signée : verrouillée" "$(curl -s -H "$B" -X PATCH -d '{"signed":null}' $U/docs/induction/s2)" 'déjà signée'
echo "> outillage"
F=$(date -u -d "+90 days" +%F); P=$(date -u -d "-3 days" +%F)
ok "bureau : outil au registre" "$(curl -s -H "$B" -X PUT -d "{\"toolNo\":\"TLV-T-001\",\"name\":\"Clé dynamométrique\",\"status\":\"service\",\"calRequired\":true,\"nextDue\":\"$F\",\"history\":[]}" $U/docs/tools/tq1)" '"ok":true'
curl -s -H "$B" -X PUT -d "{\"toolNo\":\"TLV-T-002\",\"name\":\"Manomètre\",\"status\":\"service\",\"calRequired\":true,\"nextDue\":\"$P\",\"history\":[]}" $U/docs/tools/tq2 >/dev/null
ok "terrain : n'ajoute pas d'outil" "$(curl -s -H "$HT" -X PUT -d '{"toolNo":"X","name":"X"}' $U/docs/tools/tq9)" 'rôle'
ok "terrain : sort un outil utilisable" "$(curl -s -H "$HT" -X PATCH -d '{"out":{"staffId":"s1","reg":"9H-ABC","at":"2026-11-19T10:00:00Z"},"history":[{"at":"2026-11-19T10:00:00Z","type":"out","text":"Marc"}]}' $U/docs/tools/tq1)" '"ok":true'
ok "terrain : outil à l'étalonnage dépassé bloqué" "$(curl -s -H "$HT" -X PATCH -d '{"out":{"staffId":"s1","at":"2026-11-19T10:00:00Z"}}' $U/docs/tools/tq2)" 'ne peut pas sortir'
ok "terrain : ne change pas le registre" "$(curl -s -H "$HT" -X PATCH -d '{"nextDue":"2099-01-01","name":"Autre"}' $U/docs/tools/tq2 >/dev/null; curl -s -H "$HT" $U/docs/tools/tq2)" "\"nextDue\":\"$P\""
ok "terrain : n'efface pas l'historique" "$(curl -s -H "$HT" -X PATCH -d '{"history":[]}' $U/docs/tools/tq1)" 'Historique'
ok "terrain : rentre l'outil" "$(curl -s -H "$HT" -X PATCH -d '{"out":null,"history":[{"at":"2026-11-19T10:00:00Z","type":"out","text":"Marc"},{"at":"2026-11-19T12:00:00Z","type":"in","text":"Marc"}]}' $U/docs/tools/tq1)" '"ok":true'
no "outil rentré" "$(curl -s -H "$HT" $U/docs/tools/tq1)" '"out":{'
ok "terrain : laboratoires en lecture seule" "$(curl -s -H "$HT" -X PUT -d '{"name":"Labo X"}' $U/docs/labs/lx)" 'rôle'
ok "historique : outil nommé" "$(curl -s -H "$A" "$U/log?coll=tools")" 'Outil TLV-T-001'
echo "> pièces"
ok "terrain : envoi de pièce" "$(curl -s -H "$HT" -X PUT -d '{"dir":"out","kind":"station","status":"prep","pn":"123-456","qty":1,"from":"TLV","to":"ETM","aog":true}' $U/docs/partMoves/pm1)" '"ok":true'
ok "terrain : met à jour l'envoi" "$(curl -s -H "$HT" -X PATCH -d '{"status":"sent","awb":"1234567890","carrier":"dhl"}' $U/docs/partMoves/pm1)" '"ok":true'
ok "terrain : ne supprime pas" "$(curl -s -H "$HT" -X DELETE $U/docs/partMoves/pm1)" 'rôle'
ok "historique : mouvement nommé" "$(curl -s -H "$A" "$U/log?coll=partMoves")" 'Envoi 123-456 TLV→ETM'
echo "> réception de pièces (Part Receiving Inspection) et signature numérique"
ok "inspection: same check keys on the server and on the screen" "$(node -e '
const fs=require("fs"),p=process.argv[1]+"/../";const js=fs.readFileSync(p+"js/inspection.js","utf8"),php=fs.readFileSync(p+"api/sign.php","utf8");
const out={};for(const c of ["component","standard","material","tool"]){const a=js.match(new RegExp(c+": \\[\"[^\"]+\", (\\[[^\\]]+\\])"))[1],b=php.match(new RegExp("\x27"+c+"\x27\\s*=> (\\[[^\\]]+\\])"))[1].replace(/\x27/g,"\"");out[c]=JSON.stringify(JSON.parse(a))===JSON.stringify(JSON.parse(b));}
const na=JSON.parse(js.match(/RI_NA = (\[[^\]]+\])/)[1]).join(),nb=php.match(/INSP_NA = \[([^\]]+)\]/)[1].replace(/[\x27 ]/g,"");console.log(Object.values(out).every(Boolean)&&na===nb?"same":"differs "+JSON.stringify(out));' "$D")" '^same$'
curl -s -H "$HT" -X PUT -d '{"dir":"in","kind":"supplier","status":"sent","pn":"RI-PN","qty":1,"from":"SUP","to":"TLV"}' $U/docs/partMoves/pmri >/dev/null
echo '%PDF-1.4 form 1' > $T/form1.pdf; RF=$(curl -s -H "$HT" -F "file=@$T/form1.pdf" $U/files | jget id)
CK='{"pack":{"r":"ok"},"type":{"r":"na"},"caps":{"r":"ok"},"ident":{"r":"ok"},"qty":{"r":"ok"},"shelf":{"r":"na"},"cert":{"r":"ok"},"remarks":{"r":"ok"},"adllp":{"r":"na"},"elig":{"r":"ok"},"supplier":{"r":"ok"},"sup":{"r":"ok"},"tag":{"r":"ok"}}'
RI="{\"cls\":\"component\",\"pn\":\"RI-PN\",\"desc\":\"Fuel pump\",\"serial\":\"SN1\",\"qty\":1,\"date\":\"2026-12-28\",\"supplier\":\"SUP\",\"cert\":\"EASA Form 1\",\"certNo\":\"F1-77\",\"moveId\":\"pmri\",\"files\":[{\"id\":\"$RF\",\"name\":\"form1.pdf\"}],\"decision\":\"accept\",\"checks\":$CK,\"status\":\"accepted\",\"no\":\"RI-FAKE\",\"signs\":{\"inspector\":{\"name\":\"Fake\"}}}"
ok "terrain : prépare une inspection" "$(curl -s -H "$HT" -X PUT -d "$RI" $U/docs/inspections/ri1)" '"ok":true'
R=$(curl -s -H "$HT" $U/docs/inspections/ri1); ok "numéro donné par le serveur" "$R" "\"no\":\"RI-$(date -u +%Y)-0001\""; ok "toujours un brouillon" "$R" '"status":"draft"'; no "pas de signature écrite à la main" "$R" 'Fake'
curl -s -H "$HT" -X PUT -d '{"pn":"X"}' $U/docs/inspections/ri2 >/dev/null; ok "numéro suivant" "$(curl -s -H "$HT" $U/docs/inspections/ri2)" '\-0002"'
ok "brouillon : l'auteur le supprime" "$(curl -s -H "$HT" -X DELETE $U/docs/inspections/ri2)" '"ok":true'
seen() { curl -s -H "$A" $U/docs/inspections/$1 | php -r 'echo json_encode(json_decode(stream_get_contents(STDIN))->data);'; }
sgn() { php -r '$p=new PDO("sqlite:".$argv[1]); $s=$p->query("SELECT v FROM ways_kv WHERE k=\"tfa:u2\"")->fetchColumn(); if ($s) { $v=json_decode($s,true); $v["step"]=0; $p->prepare("UPDATE ways_kv SET v=? WHERE k=\"tfa:u2\"")->execute([json_encode($v)]); }' $T/t.db
  curl -s -H "${3:-$HT}" -X POST -d "{\"slot\":\"inspector\",\"code\":\"$2\",\"seen\":${4:-$(seen $1)}}" $U/sign/inspections/$1; }
ok "clé d'API : ne signe pas" "$(sgn ri1 000000 "$K")" 'signed-in person'
ok "sans second facteur : pas de signature" "$(sgn ri1 000000)" 'two-factor'
MS=$(curl -s -H "$HT" -X POST $U/auth/tfa/enable | jget secret); curl -s -H "$HT" -X POST -d "{\"code\":\"$(php $D/totp.php $MS)\"}" $U/auth/tfa/confirm >/dev/null; mc() { php $D/totp.php $MS; }
ok "sans autorisation : pas de signature" "$(sgn ri1 $(mc))" 'not authorised'
ok "terrain : ne s'autorise pas lui-même" "$(curl -s -H "$HT" -X PATCH -d '{"recvAuth":true}' $U/docs/staff/s1)" 'managed by Headquarters'
curl -s -H "$A" -X PATCH -d '{"recvAuth":true}' $U/docs/staff/s1 >/dev/null
rule() { curl -s -H "$HT" -X PATCH -d "$2" $U/docs/inspections/ri1 >/dev/null; ok "$1" "$(sgn ri1 $(mc))" "$3"; curl -s -H "$HT" -X PUT -d "$RI" $U/docs/inspections/ri1 >/dev/null; }
rule "composant avec CoC seulement : pas accepté" '{"cert":"CoC"}' 'EASA Form 1 or equivalent'
rule "point Not OK : pas accepté" '{"checks":{"pack":{"r":"nok","note":"Dent"}}}' 'cannot be accepted'
rule "point Not OK sans explication" '{"checks":{"pack":{"r":"nok"}},"decision":"quarantine"}' 'Describe the discrepancy'
rule "point sans réponse" '{"checks":{"cert":null}}' 'Answer every check'
rule "N/A interdit sur le certificat" '{"checks":{"cert":{"r":"na"}}}' 'Answer every check'
rule "date limite dépassée" '{"expires":"2020-01-01"}' 'expired'
rule "certificat à joindre" '{"files":[]}' 'Attach the certificate'
rule "quarantaine sans raison" '{"decision":"quarantine"}' 'Give the reason'
OLD=$(seen ri1); curl -s -H "$B" -X PATCH -d '{"qty":2}' $U/docs/inspections/ri1 >/dev/null
ok "fiche changée entre-temps : signature refusée" "$(sgn ri1 $(mc) "$HT" "$OLD")" 'changed in the meantime'
curl -s -H "$HT" -X PUT -d "$RI" $U/docs/inspections/ri1 >/dev/null
ok "mauvais code refusé" "$(sgn ri1 000000)" 'Wrong code'
ok "signature" "$(sgn ri1 $(mc))" '"status":"accepted".*"name":"Marc Terrain"'
ok "signature valide" "$(curl -s -H "$B" $U/sign/inspections/ri1)" '"ok":true,"name":"Marc Terrain"'
ok "deuxième signature refusée" "$(sgn ri1 $(mc))" 'already signed'
ok "transfert noté reçu, certificat vérifié" "$(curl -s -H "$HT" $U/docs/partMoves/pmri)" '"status":"received".*"receivedBy":"Marc Terrain","certOk":true'
ok "fiche signée : verrouillée (terrain)" "$(curl -s -H "$HT" -X PATCH -d '{"qty":5}' $U/docs/inspections/ri1)" 'it is locked'
ok "fiche signée : verrouillée (admin)" "$(curl -s -H "$A" -X PATCH -d '{"signs":null}' $U/docs/inspections/ri1)" 'it is locked'
ok "fiche signée : pas de suppression (admin)" "$(curl -s -H "$A" -X DELETE $U/docs/inspections/ri1)" 'it is locked'
ok "fiche signée : pas de suppression en lot" "$(curl -s -H "$A" -X POST -d '{"inspections":["ri1"]}' $U/delete)" 'it is locked'
ok "fichier d'une fiche signée : gardé" "$(curl -s -H "$A" -X DELETE $U/files/$RF)" 'cannot be deleted'
ok "historique : inspection nommée" "$(curl -s -H "$A" "$U/log?coll=inspections")" 'Receiving inspection RI-'
echo "tampered" >> $T/up/$RF; ok "fichier modifié : signature invalide" "$(curl -s -H "$B" $U/sign/inspections/ri1)" 'changed after it was signed'
cp $T/form1.pdf $T/up/$RF; ok "fichier d'origine : valide" "$(curl -s -H "$B" $U/sign/inspections/ri1)" '"ok":true,"name"'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->exec("UPDATE ways_docs SET data=replace(data,\"SN1\",\"SN9\") WHERE coll=\"inspections\"");' $T/t.db
ok "base modifiée à la main : signature invalide" "$(curl -s -H "$B" $U/sign/inspections/ri1)" 'changed after it was signed'
echo "> outil revenu d'étalonnage"
curl -s -H "$B" -X PUT -d '{"toolNo":"TLV-T-050","name":"Torque wrench","serial":"TW50","status":"lab","calRequired":true,"nextDue":"2026-01-01","job":{"labId":"l1"},"history":[]}' $U/docs/tools/tqr >/dev/null
TCK='{"pack":{"r":"ok"},"acc":{"r":"na"},"tident":{"r":"ok"},"calcert":{"r":"ok"},"calstd":{"r":"ok"},"calres":{"r":"ok"},"found":{"r":"ok"},"label":{"r":"ok"},"func":{"r":"ok"},"ttag":{"r":"ok"}}'
TI="{\"cls\":\"tool\",\"toolId\":\"tqr\",\"pn\":\"TLV-T-050\",\"desc\":\"Torque wrench\",\"qty\":1,\"date\":\"2026-12-28\",\"supplier\":\"WAYS\",\"certNo\":\"CAL-9\",\"calDate\":\"$P\",\"calDue\":\"$F\",\"calResult\":\"conforme\",\"files\":[{\"id\":\"$RF\",\"name\":\"cal.pdf\"}],\"decision\":\"accept\",\"checks\":$TCK}"
curl -s -H "$HT" -X PUT -d "$TI" $U/docs/inspections/rt1 >/dev/null; curl -s -H "$HT" -X PATCH -d '{"calResult":"non_conforme"}' $U/docs/inspections/rt1 >/dev/null
ok "outil non conforme : pas accepté" "$(sgn rt1 $(mc))" 'can be accepted'
curl -s -H "$HT" -X PATCH -d '{"decision":"quarantine","reason":"Out of tolerance"}' $U/docs/inspections/rt1 >/dev/null
ok "outil en quarantaine : signé" "$(sgn rt1 $(mc))" '"status":"quarantine"'
ok "outil en quarantaine : hors service" "$(curl -s -H "$B" $U/docs/tools/tqr)" '"status":"us"'
curl -s -H "$HT" -X PUT -d "$TI" $U/docs/inspections/rt2 >/dev/null; curl -s -H "$HT" -X PATCH -d "{\"calDue\":\"$P\"}" $U/docs/inspections/rt2 >/dev/null
ok "outil : échéance passée refusée" "$(sgn rt2 $(mc))" 'must be in the future'
curl -s -H "$HT" -X PATCH -d "{\"calDue\":\"$F\"}" $U/docs/inspections/rt2 >/dev/null
ok "outil accepté : signé" "$(sgn rt2 $(mc))" '"status":"accepted"'
R=$(curl -s -H "$B" $U/docs/tools/tqr); ok "outil : en service" "$R" '"status":"service"'; ok "outil : nouvelle échéance" "$R" "\"nextDue\":\"$F\""; ok "outil : certificat repris une seule fois" "$(echo "$R" | grep -o '"number":"CAL-9"' | wc -l)" '^1$'
echo "> stock de pièces (Parts Stock)"
st() { curl -s -H "$1" -X POST -d "{\"op\":\"${4:-stocktest-$(date +%s%N)}\",${3#\{}" $U/stock/$2; }
fnc() { curl -s -H "$A" -X PATCH -d "{\"function\":\"$1\"}" $U/docs/staff/s1 >/dev/null; }
sdoc() { curl -s -H "$B" $U/docs/$1 | php -r '$n=0;$d=json_decode(stream_get_contents(STDIN),true)["docs"]; foreach($d as $x){$v=$x["data"]; if (($v[$argv[1]]??"")==$argv[2] && (count($argv)<4 || ($v[$argv[3]]??"")==$argv[4])) {echo $x["id"]; break;}}' "${@:2}"; }
sfld() { curl -s -H "$B" $U/docs/stock/$1 | php -r '$v=json_decode(stream_get_contents(STDIN),true)["data"][$argv[1]]??""; echo is_array($v)?json_encode($v):$v;' $2; }
FN0=$(curl -s -H "$B" $U/docs/staff/s1 | php -r 'echo json_decode(stream_get_contents(STDIN),true)["data"]["function"]??"";')
fnc mechanic
ok "stock : la clé d'API ne bouge rien" "$(st "$K" locs '{"kind":"serviceable","items":[{"store":"MAIN"}]}')" 'signed-in person'
ok "stock : un mécanicien ne crée pas d'emplacement" "$(st "$HT" locs '{"kind":"serviceable","items":[{"store":"MAIN"}]}')" 'Only the Store Keeper'
ok "stock : emplacements créés" "$(st "$B" locs '{"kind":"serviceable","items":[{"store":"main","rack":"a","shelf":"1","bin":"1"},{"store":"MAIN","rack":"A","shelf":"1","bin":"2"}]}')" '"created":2,"existing":0'
ok "stock : code déjà pris, pas de doublon" "$(st "$B" locs '{"kind":"serviceable","items":[{"store":"MAIN","rack":"A","shelf":"1","bin":"1"}]}')" '"created":0,"existing":1'
st "$B" locs '{"kind":"quarantine","items":[{"store":"MAIN","rack":"Q"}]}' >/dev/null; st "$B" locs '{"kind":"unserviceable","items":[{"store":"MAIN","rack":"U"}]}' >/dev/null
L1=$(sdoc stockLocs code MAIN-A-1-1); L2=$(sdoc stockLocs code MAIN-A-1-2); LQ=$(sdoc stockLocs code MAIN-Q); LU=$(sdoc stockLocs code MAIN-U)
SRI=$(echo "$RI" | sed 's/"moveId":"pmri",//; s/RI-PN/ST-PN/; s/"serial":"SN1"/"batch":"B1"/; s/"qty":1/"qty":10/')
curl -s -H "$HT" -X PUT -d "$SRI" $U/docs/inspections/rs1 >/dev/null
ok "stock : inspection non signée refusée" "$(st "$B" receive "{\"inspId\":\"rs1\",\"locId\":\"$L1\",\"qty\":1}")" 'signed receiving inspection'
sgn rs1 $(mc) >/dev/null
ok "stock : entrée réservée au magasin" "$(st "$HT" receive "{\"inspId\":\"rs1\",\"locId\":\"$L1\",\"qty\":1}")" 'Only the Store Keeper'
ok "stock : pas plus que la quantité inspectée" "$(st "$B" receive "{\"inspId\":\"rs1\",\"locId\":\"$L1\",\"qty\":11}")" 'Only 10 EA available'
fnc storekeeper
ok "stock : le magasinier range 8" "$(st "$HT" receive "{\"inspId\":\"rs1\",\"locId\":\"$L1\",\"qty\":8}" stock-recv-1)" "\"no\":\"ST-$(date -u +%Y)-0001\""
ok "stock : même envoi répété, compté une fois" "$(st "$HT" receive "{\"inspId\":\"rs1\",\"locId\":\"$L1\",\"qty\":8}" stock-recv-1)" '"repeat":true'
ok "stock : 1 monté directement" "$(st "$HT" direct '{"inspId":"rs1","qty":1,"reg":"4x-ica"}')" '"ok":true'
ok "stock : il n'en reste qu'un à ranger" "$(st "$HT" receive "{\"inspId\":\"rs1\",\"locId\":\"$L1\",\"qty\":2}")" 'Only 1 EA available'
A1=$(sdoc stock pn ST-PN locId $L1); ok "stock : 8 en place" "$(sfld $A1 qty)" '^8$'; ok "stock : certificat repris" "$(sfld $A1 certNo)" 'F1-77'
ok "stock : quantité pas modifiable à la main" "$(curl -s -H "$A" -X PATCH -d '{"qty":99}' $U/docs/stock/$A1)" 'only through a stock movement'
ok "stock : pas de suppression" "$(curl -s -H "$A" -X DELETE $U/docs/stock/$A1)" 'only through a stock movement'
ok "stock : journal pas modifiable" "$(curl -s -H "$A" -X PATCH -d '{"qty":1}' $U/docs/stockTx/stock-recv-1-0)" 'only through a stock movement'
ok "stock : note modifiable" "$(curl -s -H "$HT" -X PATCH -d '{"notes":"Top shelf"}' $U/docs/stock/$A1)" '"ok":true'
ok "stock : 3 déplacés" "$(st "$HT" move "{\"lotId\":\"$A1\",\"locId\":\"$L2\",\"qty\":3}")" '"ok":true'
A2=$(sdoc stock pn ST-PN locId $L2); ok "stock : 5 restent" "$(sfld $A1 qty)" '^5$'; ok "stock : même n° de lot" "$(sfld $A2 no)" "$(sfld $A1 no)"
fnc mechanic
ok "stock : sortie sans avion refusée" "$(st "$HT" issue "{\"lotId\":\"$A1\",\"qty\":1,\"kind\":\"aircraft\"}")" 'Fill in the aircraft'
ok "stock : sortie trop grande refusée" "$(st "$HT" issue "{\"lotId\":\"$A1\",\"qty\":6,\"kind\":\"aircraft\",\"reg\":\"4X-ICA\"}")" 'Only 5 EA available'
ok "stock : un mécanicien sort 2 pour un avion" "$(st "$HT" issue "{\"lotId\":\"$A1\",\"qty\":2,\"kind\":\"aircraft\",\"reg\":\"4X-ICA\"}" stock-issue-1)" '"ok":true'
ok "stock : un mécanicien ne met pas au rebut" "$(st "$HT" issue "{\"lotId\":\"$A1\",\"qty\":1,\"kind\":\"scrap\",\"reason\":\"x\"}")" 'Only the Store Keeper'
ok "stock : retour sur l'étagère réservé au magasin" "$(st "$HT" return "{\"txId\":\"stock-issue-1-0\",\"locId\":\"$L1\",\"qty\":1,\"intact\":true}")" 'quarantine'
ok "stock : retour sans contrôle refusé" "$(st "$B" return "{\"txId\":\"stock-issue-1-0\",\"locId\":\"$L1\",\"qty\":1}")" 'only if it is unused'
ok "stock : retour contrôlé" "$(st "$B" return "{\"txId\":\"stock-issue-1-0\",\"locId\":\"$L1\",\"qty\":1,\"intact\":true}")" '"ok":true'
ok "stock : pas plus rendu que sorti" "$(st "$B" return "{\"txId\":\"stock-issue-1-0\",\"locId\":\"$L1\",\"qty\":2,\"intact\":true}")" 'Only 1 EA available'
ok "stock : mise en quarantaine, raison demandée" "$(st "$B" move "{\"lotId\":\"$A2\",\"locId\":\"$LQ\",\"qty\":3}")" 'Give the reason'
st "$B" move "{\"lotId\":\"$A2\",\"locId\":\"$LQ\",\"qty\":3,\"reason\":\"Bag open\"}" >/dev/null; AQ=$(sdoc stock pn ST-PN locId $LQ)
ok "stock : en quarantaine" "$(sfld $AQ cond)" '^Q$'
ok "stock : quarantaine, pas de sortie sur avion" "$(st "$B" issue "{\"lotId\":\"$AQ\",\"qty\":1,\"kind\":\"aircraft\",\"reg\":\"4X-ICA\"}")" 'not serviceable'
# l'inspection d'origine, même signée dans la même seconde que la mise en quarantaine ou après, ne libère pas : il en faut une autre
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("UPDATE ways_docs SET data=json_set(data,?,?) WHERE coll=? AND id=?")->execute(["$.heldAt","2020-01-01T00:00:00Z","stock",$argv[2]]);' $T/t.db $AQ
ok "stock : libération sans autorisation refusée" "$(st "$B" move "{\"lotId\":\"$AQ\",\"locId\":\"$L2\",\"qty\":3,\"reason\":\"ok\"}")" 'receiving inspection authorisation'
fnc storekeeper; ok "stock : libération par une personne autorisée" "$(st "$HT" move "{\"lotId\":\"$AQ\",\"locId\":\"$L2\",\"qty\":3,\"reason\":\"Checked\"}")" '"ok":true'
SR2=$(echo "$SRI" | sed 's/"batch":"B1"/"batch":"B2"/; s/"decision":"accept"/"decision":"quarantine","reason":"Form 1 missing"/')
curl -s -H "$HT" -X PUT -d "$SR2" $U/docs/inspections/rs2 >/dev/null; sgn rs2 $(mc) >/dev/null
ok "stock : inspection en quarantaine, pas sur l'étagère" "$(st "$HT" receive "{\"inspId\":\"rs2\",\"locId\":\"$L1\",\"qty\":10}")" 'choose a quarantine location'
ok "stock : inspection en quarantaine rangée" "$(st "$HT" receive "{\"inspId\":\"rs2\",\"locId\":\"$LQ\",\"qty\":10}")" '"ok":true'; BQ=$(sdoc stock batch B2)
ok "stock : libération sans inspection de suivi refusée" "$(st "$HT" move "{\"lotId\":\"$BQ\",\"locId\":\"$L1\",\"qty\":10,\"reason\":\"ok\"}")" 'sign a follow-up inspection'
curl -s -H "$HT" -X PUT -d "$(echo "$SRI" | sed 's/"batch":"B1"/"batch":"B2","prevId":"rs2"/; s/F1-77/F1-88/')" $U/docs/inspections/rs3 >/dev/null; sgn rs3 $(mc) >/dev/null
ok "stock : le suivi ne compte pas la pièce deux fois" "$(st "$HT" receive "{\"inspId\":\"rs3\",\"locId\":\"$L1\",\"qty\":1}")" 'Only 0 EA available'
ok "stock : libérée par l'inspection de suivi" "$(st "$HT" move "{\"lotId\":\"$BQ\",\"locId\":\"$L1\",\"qty\":10}")" '"ok":true'
B1=$(sdoc stock batch B2 locId $L1); ok "stock : nouveau certificat repris" "$(sfld $B1 certNo)" 'F1-88'
ok "stock existant sans certificat : pas sur l'étagère" "$(st "$HT" opening "{\"pn\":\"seal-1\",\"desc\":\"Sealant\",\"batch\":\"S1\",\"qty\":4,\"locId\":\"$L1\"}")" 'Without its certificate'
ok "stock existant périmé : pas sur l'étagère" "$(st "$HT" opening "{\"pn\":\"seal-1\",\"desc\":\"Sealant\",\"batch\":\"S1\",\"qty\":4,\"cert\":\"CoC\",\"certNo\":\"C1\",\"expires\":\"2020-01-01\",\"locId\":\"$L1\"}")" 'expired'
ok "stock existant ajouté" "$(st "$HT" opening "{\"pn\":\"seal-1\",\"desc\":\"Sealant\",\"batch\":\"S1\",\"qty\":4,\"cert\":\"CoC\",\"certNo\":\"C1\",\"expires\":\"$F\",\"locId\":\"$L1\"}")" '"ok":true'; S1=$(sdoc stock pn SEAL-1)
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("UPDATE ways_docs SET data=replace(data,?,\"2020-01-01\") WHERE coll=\"stock\" AND id=?")->execute([$argv[2],$argv[3]]);' $T/t.db $F $S1
ok "stock périmé : ne sort plus sur un avion" "$(st "$HT" issue "{\"lotId\":\"$S1\",\"qty\":1,\"kind\":\"aircraft\",\"reg\":\"4X-ICA\"}")" 'shelf life has expired'
ok "stock : comptage, écart sans raison refusé" "$(st "$HT" count "{\"locId\":\"$L1\",\"lines\":[{\"lotId\":\"$S1\",\"seen\":4,\"qty\":3}]}")" 'reason for the difference'
ok "stock : comptage sur un stock changé refusé" "$(st "$HT" count "{\"locId\":\"$L1\",\"reason\":\"x\",\"lines\":[{\"lotId\":\"$S1\",\"seen\":9,\"qty\":3}]}")" 'changed in the meantime'
ok "stock : comptage corrigé" "$(st "$HT" count "{\"locId\":\"$L1\",\"reason\":\"One tube used\",\"lines\":[{\"lotId\":\"$S1\",\"seen\":4,\"qty\":3}]}")" '"differences":1'; ok "stock : 3 après comptage" "$(sfld $S1 qty)" '^3$'
ok "stock : envoi vers une station, transfert préparé" "$(st "$HT" issue "{\"lotId\":\"$B1\",\"qty\":2,\"kind\":\"station\",\"to\":\"lgg\"}" stock-send-1)" '"moveId":"pm-stock-send-1"'
ok "stock : transfert prérempli" "$(curl -s -H "$B" $U/docs/partMoves/pm-stock-send-1)" '"pn":"ST-PN".*"certNo":"F1-88".*"to":"LGG"'
ok "stock : emplacement occupé pas fermé" "$(st "$HT" loc "{\"id\":\"$L1\",\"kind\":\"serviceable\",\"active\":false}")" 'still holds parts'
ok "stock : minimum" "$(st "$HT" part '{"pn":"seal-1","desc":"Sealant","min":5}')" '"ok":true'
ok "stock : la somme des mouvements est égale au stock" "$(curl -s -H "$B" $U/docs/stockTx | php -r '$t=0; foreach (json_decode(stream_get_contents(STDIN),true)["docs"] as $x) $t+=$x["data"]["delta"]; echo $t;')=$(curl -s -H "$B" $U/docs/stock | php -r '$t=0; foreach (json_decode(stream_get_contents(STDIN),true)["docs"] as $x) $t+=$x["data"]["qty"]; echo $t;')" '^18=18$'
ok "historique : mouvement de stock nommé" "$(curl -s -H "$A" "$U/log?coll=stockTx")" 'Stock issue ST-'
fnc "$FN0"
curl -s -H "$HT" -X PUT -d "$RI" $U/docs/inspections/ri3 >/dev/null; for i in 1 2 3 4 5; do sgn ri3 000000 >/dev/null; done
ok "5 mauvais codes : bloqué" "$(sgn ri3 $(mc))" 'Too many wrong codes'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->exec("DELETE FROM ways_kv WHERE k=\"tfa:u2\" OR k LIKE \"signfail:%\"");' $T/t.db
echo "> voyages"
ok "bureau : hôtel" "$(curl -s -H "$B" -X PUT -d '{"name":"Hôtel Test TLV"}' $U/docs/hotels/h1)" '"ok":true'
ok "bureau : vol de Marc" "$(curl -s -H "$B" -X PUT -d '{"kind":"flight","staffId":"s1","date":"2026-12-01","from":"BRU","to":"TLV","pnr":"PNRMARC"}' $U/docs/travel/f1)" '"ok":true'
ok "bureau : vol d'un collègue" "$(curl -s -H "$B" -X PUT -d '{"kind":"flight","staffId":"s2","date":"2026-12-01","from":"BRU","to":"TLV","pnr":"PNRAUTRE"}' $U/docs/travel/f2)" '"ok":true'
R=$(curl -s -H "$HT" $U/docs/travel); ok "terrain : voit son propre vol" "$R" 'PNRMARC'; no "terrain : ne voit pas le vol d'un collègue" "$R" 'PNRAUTRE'
no "terrain : changements sans le vol d'un collègue" "$(curl -s -H "$HT" "$U/changes?since=0")" 'PNRAUTRE'
ok "terrain : vol d'un collègue introuvable" "$(curl -s -H "$HT" $U/docs/travel/f2)" 'introuvable'
ok "terrain : ne réserve pas" "$(curl -s -H "$HT" -X PATCH -d '{"pnr":"X"}' $U/docs/travel/f1)" 'rôle'
ok "terrain : hôtels visibles" "$(curl -s -H "$HT" $U/docs/hotels)" 'Hôtel Test TLV'
ok "historique : vol nommé" "$(curl -s -H "$A" "$U/log?coll=travel")" 'Flight 2026-12-01 BRU→TLV Marc Terrain'
echo "> avions"
ok "bureau : avion" "$(curl -s -H "$B" -X PUT -d '{"reg":"4X-EKA","acType":"B777","licences":["E","I"],"active":true}' $U/docs/aircraft/ac1)" '"ok":true'
ok "terrain : avions visibles" "$(curl -s -H "$HT" $U/docs/aircraft)" '4X-EKA'
ok "terrain : ne modifie pas un avion" "$(curl -s -H "$HT" -X PATCH -d '{"msn":"1"}' $U/docs/aircraft/ac1)" 'rôle'
ok "historique : avion nommé" "$(curl -s -H "$A" "$U/log?coll=aircraft")" 'Avion 4X-EKA'
echo "> types d'appareils et Type Ratings détaillés"
ok "bureau : type d'appareil" "$(curl -s -H "$B" -X PUT -d '{"maker":"Boeing","code":"B747","models":[{"name":"-400","engines":["RR RB211","PW 4000"]}]}' $U/docs/actypes/at1)" '"ok":true'
ok "terrain : lit les types" "$(curl -s -H "$HT" $U/docs/actypes)" 'RB211'
ok "terrain : ne modifie pas un type" "$(curl -s -H "$HT" -X PATCH -d '{"name":"x"}' $U/docs/actypes/at1)" 'rôle'
ok "historique : type nommé" "$(curl -s -H "$A" "$U/log?coll=actypes")" "Type d'appareil B747"
ok "administrateur : Type Ratings détaillés" "$(curl -s -H "$A" -X PUT -d '{"name":"Tech TR","function":"engineer","typeRatings":[{"t":"B747","m":"-400","e":"RR RB211","lic":"E+I","crs":true},{"t":"B777","m":"","e":"","lic":"E","crs":false}],"ratings":{"B777":"E"}}' $U/docs/staff/str)" '"ok":true'
ok "ratings recalculé (avec CRS seulement)" "$(curl -s -H "$B" $U/docs/staff/str)" '"ratings":{"B747":"E+I"}'
ok "terrain : voit les Type Ratings" "$(curl -s -H "$HT" $U/docs/staff/str)" '"crs":false'
ok "patch : ratings suit les Type Ratings" "$(curl -s -H "$A" -X PATCH -d '{"typeRatings":[{"t":"B777","lic":"E+F","crs":true}]}' $U/docs/staff/str >/dev/null; curl -s -H "$B" $U/docs/staff/str)" '"ratings":{"B777":"E+F"}'
ok "approval général compté dans ratings" "$(curl -s -H "$A" -X PATCH -d '{"typeRatings":[{"t":"B747","m":"-400","lic":"I","crs":true},{"t":"B767","lic":"I","crs":true}],"approvals":[{"code":"E","label":"EASA","types":["B747"]}]}' $U/docs/staff/str >/dev/null; curl -s -H "$B" $U/docs/staff/str)" '"ratings":{"B747":"I+E","B767":"I"}'
ok "Type Rating : catégorie maison gardée" "$(curl -s -H "$A" -X PATCH -d '{"typeRatings":[{"t":"B777","lic":"E+RUN-UP","crs":true}]}' $U/docs/staff/str >/dev/null; curl -s -H "$B" $U/docs/staff/str)" '"ratings":{"B777":"E+RUN-UP"}'
echo "> charge sheet"
ok "bureau : ligne de Charge Sheet" "$(curl -s -H "$B" -X PUT -d '{"date":"2026-11-19","company":"MT","reg":"9H-ABC","rotation":"261119-9HABC-MT01","type":"TLV Rotation","workType":"PFSC (MT Transit 767)","qty":1,"price":2735}' $U/docs/chargeLines/cl1)" '"ok":true'
ok "terrain : Charge Sheet invisible" "$(curl -s -H "$HT" $U/docs/chargeLines)" '"docs":\[\]'
no "terrain : changements sans Charge Sheet" "$(curl -s -H "$HT" "$U/changes?since=0")" 'PFSC (MT Transit'
ok "terrain : Charge Sheet non modifiable" "$(curl -s -H "$HT" -X PUT -d '{"price":1}' $U/docs/chargeLines/cl2)" 'rôle'
ok "historique : ligne nommée" "$(curl -s -H "$A" "$U/log?coll=chargeLines")" 'Charge Sheet 261119-9HABC-MT01'
echo "> factures"
ok "bureau : brouillon de facture" "$(curl -s -H "$B" -X PUT -d '{"kind":"invoice","status":"draft","clientId":"c-m1","currency":"EUR","lines":[{"chargeLineId":"cl1","amount":2735}],"net":2735,"vat":0,"total":2735}' $U/docs/invoices/iv1)" '"ok":true'
ok "brouillon : modifiable" "$(curl -s -H "$B" -X PATCH -d '{"notes":"PO 12"}' $U/docs/invoices/iv1)" '"ok":true'
ok "émission avec numéro" "$(curl -s -H "$B" -X PATCH -d '{"status":"issued","number":"INV-00001"}' $U/docs/invoices/iv1)" '"ok":true'
ok "facture émise : plus modifiable" "$(curl -s -H "$B" -X PATCH -d '{"total":1}' $U/docs/invoices/iv1)" 'credit note'
ok "facture émise : même l'administrateur ne la supprime pas" "$(curl -s -H "$A" -X DELETE $U/docs/invoices/iv1)" 'credit note'
ok "facture émise : marquée payée" "$(curl -s -H "$B" -X PATCH -d '{"status":"paid","paid":{"by":"Bea","amount":2735}}' $U/docs/invoices/iv1)" '"ok":true'
ok "numéro de facture unique" "$(curl -s -H "$B" -X PUT -d '{"kind":"invoice","status":"issued","number":"INV-00001","lines":[]}' $U/docs/invoices/iv2)" 'already used'
ok "terrain : factures invisibles" "$(curl -s -H "$HT" $U/docs/invoices)" '"docs":\[\]'
echo "> FIDS TLV"
pkill -f "127.0.0.1:8776" || true
(php -S 127.0.0.1:8776 "$D/fids-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["fids_base","http://127.0.0.1:8776/api"]);' $T/t.db
rm -f $T/up/.fids-cache.json
R=$(curl -s -H "$HT" -X POST -d '{"flights":["5c 851","5C0852","XX9"]}' $U/fids/tlv)
ok "FIDS : cache dans un fichier (pas dans kv)" "$(ls -a $T/up)" '.fids-cache.json'
ok "FIDS : arrivée trouvée (n° normalisé)" "$R" '"5C851":\[{"dir":"A","sched":"2026-11-19T03:40:00","est":"2026-11-19T03:55:00","status":"LANDED"'
ok "FIDS : départ trouvé" "$R" '"5C852":\[{"dir":"D"'
no "FIDS : seulement les vols demandés" "$R" 'LY1'
R=$(curl -s -H "$HT" -X POST -d '{"airlines":["5C"],"flights":[]}' $U/fids/board)
ok "FIDS station : vols de la compagnie cliente" "$R" '"al":"5C","name":"CHALLENGE AIRLINES","dir":"A".*"fl":"5C851"'
no "FIDS station : pas les autres compagnies" "$R" 'LY1'
R=$(curl -s -H "$HT" -X POST -d '{"airlines":[],"flights":["LY001"]}' $U/fids/board)
ok "FIDS station : vol d'un avion du shift" "$R" '"fl":"LY1"'
R=$(curl -s -H "$HT" -X POST -d '{"names":["Challenge Airlines Malta"]}' $U/fids/board)
ok "FIDS station : compagnie sans IATA trouvée par le nom" "$R" '"fl":"5C851"'
no "FIDS station : nom, pas les autres" "$R" 'LY1'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["fids_base","http://127.0.0.1:8776/none"]); $p->prepare("DELETE FROM ways_kv WHERE k=?")->execute(["fids_cache"]);' $T/t.db ; rm -f $T/up/.fids-cache.json
echo "> flightradar24"
pkill -f "127.0.0.1:8773" || true
(php -S 127.0.0.1:8773 "$D/fr24-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["fr24_base","http://127.0.0.1:8773/api"]);' $T/t.db
ok "FR24 non configuré : saisie manuelle" "$(curl -s -H "$HT" -X POST -d '{"regs":["9H-ABC"]}' $U/fr24/track)" 'saisissez les heures'
# ADS-B Exchange (RapidAPI) : position en direct, seul ou en complément de FR24
pkill -f "127.0.0.1:8777" || true
(php -S 127.0.0.1:8777 "$D/adsbx-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["adsbx_base","http://127.0.0.1:8777"]);' $T/t.db
ok "ADSBx : clé réservée aux admins" "$(curl -s -H "$B" -X POST -d '{"key":"adsbx-good-000000000"}' $U/adsbx/config)" 'administrateurs'
curl -s -H "$A" -X POST -d '{"key":"adsbx-wrong-key-0000"}' $U/adsbx/config >/dev/null
ok "ADSBx : mauvaise clé expliquée" "$(curl -s -H "$A" -X POST -d '{}' $U/adsbx/test)" 'key refused'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["adsbx_key","adsbx-good"]);' $T/t.db
ok "ADSBx : test OK" "$(curl -s -H "$A" -X POST -d '{}' $U/adsbx/test)" '"ok":true'
no "ADSBx : clé jamais renvoyée" "$(curl -s -H "$A" $U/adsbx/status)" 'adsbx-good'
ok "ADSBx seul : le bouton de suivi est disponible" "$(curl -s -H "$HT" $U/fr24/status)" '"configured":true,"fr24":false,"adsbx":true'
R=$(curl -s -H "$HT" -X POST -d '{"regs":["OO-NOP","4x-eka","9H-XXX"],"station":"TLV"}' $U/fr24/track)
ok "ADSBx seul : au sol à la station" "$R" '"OO-NOP":{"live":{"flight":"MT201","from":"","to":"","eta":"","alt":0,"gspeed":3,"type":"B763","ground":true,"src":"ADSBx"'
ok "ADSBx seul : en vol, distance" "$R" '"4X-EKA":{"live":{"flight":"ELY028".*"alt":18000.*"dist":10[0-9]'; ok "ADSBx seul : pas vu" "$R" '"9H-XXX":\[\]'
ok "FR24 : clé réservée aux admins" "$(curl -s -H "$B" -X POST -d '{"key":"fr24-good"}' $U/fr24/config)" 'administrateurs'
curl -s -H "$A" -X POST -d '{"key":"fr24-bad-key"}' $U/fr24/config >/dev/null
ok "FR24 : mauvaise clé expliquée" "$(curl -s -H "$A" -X POST -d '{}' $U/fr24/test)" 'clé API refusée'
curl -s -H "$A" -X POST -d '{"key":"fr24-good"}' $U/fr24/config >/dev/null
ok "FR24 : test OK" "$(curl -s -H "$A" -X POST -d '{}' $U/fr24/test)" '"ok":true'
no "FR24 : clé jamais renvoyée" "$(curl -s -H "$A" $U/fr24/status)" 'fr24-good'
R=$(curl -s -H "$HT" -X POST -d '{"regs":["9h-abc","4X-ICA","OO-NOP"]}' $U/fr24/track)
ok "FR24 : avion en vol avec ETA" "$R" '"eta":"2026-11-19T14:35:00Z"'; ok "FR24 : vol terminé" "$R" '"landed":"2026-11-19T10:02:00Z"'; ok "FR24 : avion sans vol (pas de « last »), ADSBx donne la position" "$R" '"OO-NOP":{"live":{[^}]*"src":"ADSBx"[^}]*}}'
ok "FR24 : arrivée à la station" "$R" '"arr":{"at":"2026-11-19T10:02:00Z"'
R=$(curl -s -H "$HT" -X POST -d '{"regs":["9H-DEP"],"station":"TLV"}' $U/fr24/track); ok "FR24 : arrivée et départ à la station" "$R" '"dep":{"at":"2026-11-19T08:05:00Z"'
curl -s -H "$A" -X POST -d '{"key":"fr24-sandbox"}' $U/fr24/config >/dev/null
ok "FR24 : clé de test (sandbox) signalée" "$(curl -s -H "$HT" -X POST -d '{"regs":["9H-CAC"]}' $U/fr24/track)" 'clé de test (sandbox)'
curl -s -H "$A" -X POST -d '{"key":"fr24-good"}' $U/fr24/config >/dev/null
R=$(curl -s -H "$HT" -X POST -d '{"flights":["LH 2001","lh1234","LY5"]}' $U/fr24/flights)
ok "Travel : vol du technicien en cours (FR24)" "$R" '"LH1234":{"live":{"flight":"LH1234","reg":"D-AIZA","from":"MUC","to":"FRA"'
ok "Travel : étape déjà volée (FR24)" "$R" '"LH2001":{"last":{"flight":"LH2001".*"landed":"2026-12-08T07:10:00Z"'
ok "FR24 : diagnostic réservé aux admins" "$(curl -s -H "$B" -X POST -d '{"reg":"4X-ICA"}' $U/fr24/diag)" 'administrateurs'
pkill -f "127.0.0.1:8774" || true
(php -S 127.0.0.1:8774 "$D/adsbdb-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["adsbdb_base","http://127.0.0.1:8774/v0"]);' $T/t.db
ok "données avion : réservé au bureau" "$(curl -s -H "$HT" -X POST -d '{"reg":"4X-ICA"}' $U/fr24/aircraft)" 'bureau'
pkill -f "127.0.0.1:8775" || true
(php -S 127.0.0.1:8775 "$D/opensky-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["opensky_base","http://127.0.0.1:8775/api"]);' $T/t.db
R=$(curl -s -H "$B" -X POST -d '{"modeS":"738a01"}' $U/fr24/aircraft-msn); ok "données avion : MSN (OpenSky)" "$R" '"msn":"29261"'; ok "données avion : moteurs (OpenSky)" "$R" '"engines":"GE CF6-80C2B5F"'
ok "données avion : MSN inconnu" "$(curl -s -H "$B" -X POST -d '{"modeS":"ABCDEF"}' $U/fr24/aircraft-msn)" '"found":false'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["opensky_base","http://10.255.255.1/api"]);' $T/t.db
ok "données avion : OpenSky en panne ne bloque pas" "$(curl -s -m 20 -H "$B" -X POST -d '{"reg":"4X-ICA"}' $U/fr24/aircraft)" '"icaoType":"B744"'
R=$(curl -s -H "$B" -X POST -d '{"reg":"4x-ica"}' $U/fr24/aircraft); ok "données avion : ADSBdb" "$R" '"typeName":"747 412","icaoType":"B744"'; ok "données avion : Mode S" "$R" '"modeS":"738A01"'
ok "données avion : FR24 en complément" "$(curl -s -H "$B" -X POST -d '{"reg":"9H-DEP"}' $U/fr24/aircraft)" '"sources":\["Flightradar24"\]'
ok "données avion : inconnu" "$(curl -s -H "$B" -X POST -d '{"reg":"OO-ZZZ"}' $U/fr24/aircraft)" '"found":false'
R=$(curl -s -H "$A" -X POST -d '{"reg":"4X-ICA"}' $U/fr24/diag); ok "FR24 : diagnostic" "$R" '"endpoint":"flight-summary/full","params"'; no "FR24 : diagnostic sans la clé" "$R" 'fr24-good'
pkill -f "127.0.0.1:8773" || true; pkill -f "127.0.0.1:8777" || true
echo "> météo du briefing"
pkill -f "127.0.0.1:8776" || true
(php -S 127.0.0.1:8776 "$D/wx-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["wx_base","http://127.0.0.1:8776/api/data"]);' $T/t.db
R=$(curl -s -H "$HT" "$U/wx/brief?icao=LLBG"); ok "météo : METAR" "$R" 'METAR LLBG'; ok "météo : rafales du TAF" "$R" '"maxGust":48'; ok "météo : alerte rafales > 45 kt" "$R" '"alert":true'
R=$(curl -s -H "$HT" "$U/wx/brief?icao=LLHA"); ok "météo : pas d'alerte sans rafales" "$R" '"alert":false'
ok "météo : code OACI exigé" "$(curl -s -H "$HT" "$U/wx/brief?icao=TL")" 'OACI'
pkill -f "127.0.0.1:8776" || true
echo "> notion"
pkill -f "127.0.0.1:8774" || true; rm -rf $T/notion; mkdir -p $T/notion
(NOTION_MOCK_DIR=$T/notion php -S 127.0.0.1:8774 "$D/notion-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["notion_base","http://127.0.0.1:8774/v1"]);' $T/t.db
NG="secret_notion_good_token_123"; NP="https://www.notion.so/TLV-ACTIVITY-TEST-Do-not-Delete-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa?pvs=4"
ok "Notion non configuré" "$(curl -s -H "$HT" -X POST -d '{"ho":"2026-11-19-day"}' $U/notion/push)" "pas configuré"
ok "Notion : config réservée aux admins" "$(curl -s -H "$B" -X POST -d "{\"token\":\"$NG\"}" $U/notion/config)" 'administrateurs'
ok "Notion : lien de page invalide refusé" "$(curl -s -H "$A" -X POST -d '{"parent":"https://www.notion.so/rien"}' $U/notion/config)" 'invalide'
curl -s -H "$A" -X POST -d '{"token":"secret_notion_bad_token_999"}' $U/notion/config >/dev/null
ok "Notion : sans page parente, rien n'est écrit" "$(curl -s -H "$A" -X POST -d '{}' $U/notion/test)" 'page parente'
ok "Notion : page parente lue depuis le lien" "$(curl -s -H "$A" -X POST -d "{\"parent\":\"$NP\"}" $U/notion/config)" '"parent":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"'
ok "Notion : mauvais jeton expliqué" "$(curl -s -H "$A" -X POST -d '{}' $U/notion/test)" 'jeton refusé'
curl -s -H "$A" -X POST -d "{\"token\":\"$NG\"}" $U/notion/config >/dev/null
ok "Notion : test affiche la page parente" "$(curl -s -H "$A" -X POST -d '{}' $U/notion/test)" 'TLV - ACTIVITY TEST'
no "Notion : jeton jamais renvoyé" "$(curl -s -H "$A" $U/notion/status)" "$NG"
ok "Notion : shift inconnu" "$(curl -s -H "$HT" -X POST -d '{"ho":"2026-01-01-day"}' $U/notion/push)" 'pas encore de fiche'
CK='["Tool Check Per MOE 2.6.5","Cleanliness of Office","Temp / Humidity Per MOE 2.3.1","Line Vans Cleaned and Restocked","Outillage"]'
curl -s -H "$B" -X PUT -d '{"ho":"2026-11-19-day","kind":"todo","reg":"9H-ABC","text":"Roue n°3 à changer","note":"Pièce attendue"}' $U/docs/shiftItems/t1 >/dev/null
curl -s -H "$B" -X PUT -d '{"ho":"2026-11-19-day","kind":"equip","user":"MT","reg":"9H-ABC","item":"GPU","qty":2,"unit":"HR"}' $U/docs/shiftItems/e1 >/dev/null
php -r '$p=new PDO("sqlite:".$argv[1]); $r=json_decode($p->query("SELECT data FROM ways_docs WHERE coll=\"handovers\" AND id=\"2026-11-19-day\"")->fetchColumn(),true); $r["crewNotes"]=["s2"=>"only nights till 04 Dec"]; $q=$p->prepare("UPDATE ways_docs SET data=? WHERE coll=\"handovers\" AND id=\"2026-11-19-day\""); $q->execute([json_encode($r)]);' $T/t.db
R=$(curl -s -H "$HT" -X POST -d "{\"ho\":\"2026-11-19-day\",\"crew\":[\"s1\",\"s2\"],\"checks\":$CK}" $U/notion/push)
ok "Notion : le terrain envoie le handover (shift clôturé)" "$R" '"ok":true'; ok "Notion : lien de la page" "$R" 'notion.so'
NS=$(curl -s -H "Authorization: Bearer $NG" -H "Notion-Version: 2022-06-28" http://127.0.0.1:8774/v1/_dump)
J() { echo "$NS" | php -r '$S=json_decode(stream_get_contents(STDIN),true); $o=$S["obj"]; '"$1"; }
ok "Notion : page créée sous la page de test" "$(J 'foreach($o as $id=>$x) if(($x["title"]??"")==="TLV 19/11/2026 - Day Shift"||str_ends_with($x["title"]??"","19/11/2026 - Day Shift")) echo $x["parent"]["page_id"];')" 'aaaaaaaa-aaaa'
ok "Notion : les 5 sections dans l'ordre" "$(J 'foreach($o as $x) if(str_ends_with($x["title"]??"","Day Shift")) echo implode(" | ",array_map(fn($c)=>$c["text"],$x["children"]));')" '1. Uncompleted work | Uncompleted work | 2. Shift Work Planned/Done | Shift Work Planned/Done | 3. Equipment & Materials | Equipment & Materials | 4. Station Control | Station Control | .*5. Manpower & Foreman signatures | .*Taken over by : Autre Personne.* | Manpower'
ok "Notion : bases intégrées" "$(J 'foreach($o as $x) if(($x["object"]??"")==="database"&&!$x["inline"]) echo "NON";  echo "ok";')" '^ok$'
ok "Notion : avion avec CRS et travail fait" "$(J 'foreach($o as $x) if(($x["title"]??"")==="Shift Work Planned/Done") echo json_encode($x["rows"],JSON_UNESCAPED_UNICODE);')" 'C REG":"9H-ABC".*"CRS":"Autre Personne".*"Work Done":"Transit OK, roue changée"'
ok "Notion : travail non terminé" "$(J 'foreach($o as $x) if(($x["title"]??"")==="Uncompleted work") echo json_encode($x["rows"],JSON_UNESCAPED_UNICODE);')" 'Roue n°3 à changer'
ok "Notion : matériel par client" "$(J 'foreach($o as $x) if(($x["title"]??"")==="Equipment & Materials") echo json_encode($x["rows"]);')" 'User":"MT".*"Qty":2'
R=$(J 'foreach($o as $x) if(($x["title"]??"")==="Station Control") echo json_encode($x["rows"],JSON_UNESCAPED_UNICODE);')
ok "Notion : Station Control en deux colonnes" "$R" '"Name":"Tool Check Per MOE 2.6.5","Done ✅":false,"Name.":"Cleanliness of Office"'
ok "Notion : contrôle coché reporté" "$R" '"Name":"Outillage","Done ✅":true,"Name.":"","Done ✅.":false'
ok "Notion : manpower en tête, commentaire" "$(J 'foreach($o as $x) if(str_ends_with($x["title"]??"","Day Shift")) echo $x["children"][1]["text"];')" 'Manpower on Shift : MARC TERRAIN, AUTRE PERSONNE (only nights till 04 Dec)'
ok "Notion : manpower" "$(J 'foreach($o as $x) if(($x["title"]??"")==="Manpower") echo json_encode($x["rows"]);')" '"Name":"Marc Terrain","Function":"Mechanic","Type ratings":"B767 E"'
ok "Notion : lien gardé sur le shift" "$(curl -s -H "$HT" $U/docs/handovers/2026-11-19-day)" '"notion":{"url":"https:\/\/www.notion.so'
R=$(curl -s -H "$B" -X POST -d "{\"ho\":\"2026-11-19-day\",\"crew\":[\"s1\"],\"checks\":$CK}" $U/notion/push)
ok "Notion : renvoi remplace la page de l'outil" "$R" '"replaced":true'
NS=$(curl -s -H "Authorization: Bearer $NG" -H "Notion-Version: 2022-06-28" http://127.0.0.1:8774/v1/_dump)
ok "Notion : seule l'ancienne page de l'outil part à la corbeille" "$(J 'echo implode(",",array_filter($S["log"],fn($l)=>str_starts_with($l,"archive")));')" '^archive c*1$'
no "Notion : la vraie page n'est jamais touchée" "$(J 'echo json_encode($o["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]).implode(",",$S["log"]);')" 'archived\|bbbbbbbb'
ok "Notion : tout est écrit sous la page de test" "$(J 'foreach($S["log"] as $l) if(str_starts_with($l,"page ")&&!str_ends_with($l,"under aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")) echo "AILLEURS "; echo "ok";')" '^ok$'
pkill -f "127.0.0.1:8774" || true
echo "> onedrive"
pkill -f "127.0.0.1:8775" || true; rm -rf $T/od; mkdir -p $T/od
(OD_MOCK_DIR=$T/od php -S 127.0.0.1:8775 "$D/onedrive-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["od_base","http://127.0.0.1:8775"]);' $T/t.db
echo "scan ATL" > $T/scan.pdf
ok "OneDrive non configuré" "$(curl -s -H "$HT" -F "file=@$T/scan.pdf" -F item=v1 $U/onedrive/upload)" "pas configuré"
ok "OneDrive : réglages réservés aux admins" "$(curl -s -H "$B" -X POST -d '{"tenant":"tenant-ok"}' $U/onedrive/config)" 'administrateurs'
curl -s -H "$A" -X POST -d '{"tenant":"tenant-ok","clientId":"app-123","secret":"od-secret-bad","user":"station@example.test","root":"../Station TLV/Scans"}' $U/onedrive/config >/dev/null
ok "OneDrive : racine sans remontée" "$(curl -s -H "$A" $U/onedrive/status)" '"root":"Station TLV\/Scans"'
ok "OneDrive : mauvais secret expliqué" "$(curl -s -H "$A" -X POST -d '{}' $U/onedrive/test)" 'connexion refusée'
curl -s -H "$A" -X POST -d '{"secret":"od-secret-good"}' $U/onedrive/config >/dev/null
ok "OneDrive : test OK" "$(curl -s -H "$A" -X POST -d '{}' $U/onedrive/test)" 'Station TLV'
no "OneDrive : secret jamais renvoyé" "$(curl -s -H "$A" $U/onedrive/status)" 'od-secret-good'
R=$(curl -s -H "$HT" -F "file=@$T/scan.pdf;filename=ATL 123?.pdf" -F item=v1 $U/onedrive/upload)
ok "OneDrive : le terrain envoie un scan" "$R" '"ok":true'; ok "OneDrive : rangé par mois, shift et avion" "$R" '"path":"2026-11\/2026-11-19 Day\/9H-ABC\/[0-9]* ATL 123'
ok "OneDrive : fichier écrit sous la racine" "$(find $T/od -name '*ATL*' | head -1)" "$T/od/Station TLV/Scans/2026-11/2026-11-19 Day/9H-ABC/"
ok "OneDrive : scan noté sur l'avion" "$(curl -s -H "$HT" $U/docs/shiftItems/v1)" '"scans":\[{"name"'
ok "OneDrive : liste sous la racine" "$(curl -s -H "$HT" -X POST -d '{"path":"2026-11/2026-11-19 Day/9H-ABC"}' $U/onedrive/list)" 'ATL 123'
ok "OneDrive : pas de sortie de la racine" "$(curl -s -H "$HT" -X POST -d '{"path":"../../"}' $U/onedrive/list)" '"path":""'
ok "OneDrive : seulement pour un avion du shift" "$(curl -s -H "$HT" -F "file=@$T/scan.pdf" -F item=t1 $U/onedrive/upload)" 'par avion'
pkill -f "127.0.0.1:8775" || true
echo "> dropbox"
ok "adresses Dropbox réelles" "$(cd "$D/../api" && php -r 'function kv_get($k){return null;} require "dropbox.php"; echo dbx_url("oauth2","token")," ",dbx_url("api","files/list_folder")," ",dbx_url("content","files/upload");')" 'https://api.dropboxapi.com/oauth2/token https://api.dropboxapi.com/2/files/list_folder https://content.dropboxapi.com/2/files/upload'
pkill -f "127.0.0.1:8771" || true
(DBX_MOCK_DIR=$T/dbx php -S 127.0.0.1:8771 "$D/dropbox-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["dbx_base_url","http://127.0.0.1:8771"]);' $T/t.db
ok "Dropbox réservé au bureau" "$(curl -s -H "$HT" $U/dropbox/status)" 'bureau'
ok "config Dropbox réservée admin" "$(curl -s -H "$B" -X POST -d '{"appKey":"key123456"}' $U/dropbox/config)" 'administrateurs'
ok "couleur jaune refusée" "$(curl -s -H "$A" -X POST -d '{"color":"yellow"}' $U/dropbox/config)" 'jaune'
R=$(curl -s -H "$A" -X POST -d '{"appKey":"key123456","appSecret":"sec123456","vehPath":"/Station Docs/Vehicles","color":"violet"}' $U/dropbox/config)
ok "config Dropbox enregistrée" "$R" '"appSet":true'; ok "adresse de retour affichée" "$R" 'dropbox\/callback'; no "secret jamais renvoyé" "$R" 'sec123456'
ok "lien d'autorisation" "$(curl -s -H "$A" -X POST -d '{}' $U/dropbox/auth-url)" 'token_access_type=offline'
ST=$(php -r '$p=new PDO("sqlite:".$argv[1]); echo json_decode($p->query("SELECT v FROM ways_kv WHERE k=\"dbx_state\"")->fetchColumn(),true)["state"];' $T/t.db)
ok "retour : state invalide refusé" "$(curl -s "$U/dropbox/callback?code=good&state=faux")" 'expiré ou invalide'
ok "retour : compte relié" "$(curl -s "$U/dropbox/callback?code=good&state=$ST")" 'relié'
R=$(curl -s -H "$B" $U/dropbox/status); ok "statut : connecté" "$R" '"connected":true'; ok "espace d'équipe détecté" "$R" '"team":true'; ok "nom du compte" "$R" 'Station Bureau'
mkdir -p "$T/dbx/Station Docs/Vehicles" "$T/dbx/Privé"
ok "aucun dossier autorisé au départ" "$(curl -s -H "$B" -X POST -d '{"path":"/Privé"}' $U/dropbox/list)" 'non autorisé'
ok "choix des dossiers réservé admin" "$(curl -s -H "$B" -X POST -d '{"master":"12345678"}' $U/dropbox/unlock)" 'administrateurs'
ok "code maître faux refusé" "$(curl -s -H "$A" -X POST -d '{"master":"11112222"}' $U/dropbox/unlock)" 'incorrect'
ok "sans code maître, pas de navigation" "$(curl -s -H "$A" -X POST -d '{"token":"x","path":""}' $U/dropbox/browse)" 'code maître'
TK=$(curl -s -H "$A" -X POST -d '{"master":"12345678"}' $U/dropbox/unlock | php -r 'echo json_decode(stream_get_contents(STDIN),true)["token"]??"";')
ok "navigation complète avec le code maître" "$(curl -s -H "$A" -X POST -d "{\"token\":\"$TK\",\"path\":\"\"}" $U/dropbox/browse)" 'Privé'
R=$(curl -s -H "$A" -X POST -d "{\"token\":\"$TK\",\"paths\":[\"/Station Docs\",\"/Station Docs/Vehicles\"]}" $U/dropbox/folders); ok "dossiers autorisés enregistrés" "$R" '"folders":\["\/Station Docs"\]'
ok "jeton à usage unique" "$(curl -s -H "$A" -X POST -d "{\"token\":\"$TK\",\"paths\":[]}" $U/dropbox/folders)" 'code maître'
R=$(curl -s -H "$B" -X POST -d '{"path":""}' $U/dropbox/list); ok "racine = dossiers autorisés" "$R" 'Station Docs'; no "dossier privé invisible" "$R" 'Privé'
ok "dossier non autorisé refusé" "$(curl -s -H "$B" -X POST -d '{"path":"/Privé"}' $U/dropbox/list)" 'non autorisé'
ok "choix noté dans l'historique" "$(curl -s -H "$A" "$U/log?q=Dropbox")" 'Dossiers Dropbox autorisés'
mkdir -p $T/up; printf '%%PDF-1.4 ct' > $T/up/abc123def
curl -s -H "$K" -X PUT -d '{"plate":"2-JAW-708","fleetNo":"038","model":"Ford Fusion","docs":[{"id":"d1","type":"ct","name":"Autosécurité","issued":"2026-11-12","file":"abc123def","fileName":"ct.pdf","mime":"application/pdf"}]}' $U/docs/vehicles/v-dbx >/dev/null
ok "document en file d'attente" "$(curl -s -H "$B" $U/dropbox/status)" '"queue":1'
ok "copie dans Dropbox" "$(curl -s -H "$B" -X POST -d '{}' $U/dropbox/tick)" '"done":1'
R=$(curl -s -H "$K" $U/docs/vehicles/v-dbx); ok "chemin Dropbox noté" "$R" '"dbx":"\/Station Docs\/Vehicles\/038 - 2-JAW-708 - Ford Fusion\/2026-11-12 - Contr'; ok "dossier du véhicule créé et lié" "$R" 'dropbox.com\/home\/Station%20Docs'
ok "en-tête espace d'équipe" "$(tail -1 $T/dbx-mock-headers.log)" '"root":"111"'
ok "liste du dossier" "$(curl -s -H "$B" -X POST -d '{"path":"/Station Docs/Vehicles/038 - 2-JAW-708 - Ford Fusion"}' $U/dropbox/list)" 'Autos'
php -r '$p=new PDO("sqlite:".$argv[1]); $r=json_decode($p->query("SELECT data FROM ways_docs WHERE coll=\"vehicles\" AND id=\"v-dbx\"")->fetchColumn(),true); $r["docs"][]=["id"=>"d2","type"=>"ct","name"=>"Autosécurité","issued"=>"2027-11-10","expires"=>"2028-11-10","file"=>"abc123def","fileName"=>"ct2.pdf","mime"=>"application/pdf"]; file_put_contents($argv[2], json_encode($r));' $T/t.db $T/vdbx.json
curl -s -H "$K" -X PUT --data-binary @$T/vdbx.json $U/docs/vehicles/v-dbx >/dev/null
curl -s -H "$B" -X POST -d '{}' $U/dropbox/tick >/dev/null
R=$(curl -s -H "$K" $U/docs/vehicles/v-dbx); ok "CT remplacé : l'ancien passe dans Expired" "$R" 'Ford Fusion\/Expired\/2026-11-12'; ok "nouveau CT copié" "$R" 'Ford Fusion\/2027-11-10'
mkdir -p "$T/dbx/Station Docs/Scans"
ok "suivi : dossier non autorisé refusé" "$(curl -s -H "$B" -X POST -d '{"path":"/Privé","on":true}' $U/dropbox/watch)" 'non autorisé'
ok "suivi activé par le bureau" "$(curl -s -H "$B" -X POST -d '{"path":"/Station Docs/Scans","on":true}' $U/dropbox/watch)" '"path":"\/Station Docs\/Scans"'
printf 'scan' > "$T/dbx/Station Docs/Scans/CT 1-ABC-123.pdf"
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["dbx_watch_at","0"]);' $T/t.db
ok "nouveau fichier détecté" "$(curl -s -H "$B" -X POST -d '{}' $U/dropbox/tick)" '"found":1'
ok "compteur par personne" "$(curl -s -H "$A" $U/dropbox/status)" '"newCount":1'
R=$(curl -s -H "$B" $U/dropbox/new); ok "événement proposé" "$R" 'CT 1-ABC-123.pdf'
curl -s -H "$B" -X POST -d '{"upTo":1}' $U/dropbox/new-ack >/dev/null
ok "vu par la personne" "$(curl -s -H "$B" $U/dropbox/status)" '"newCount":0'; ok "toujours proposé aux autres" "$(curl -s -H "$A" $U/dropbox/status)" '"newCount":1'
ok "suivi arrêté" "$(curl -s -H "$B" -X POST -d '{"path":"/Station Docs/Scans","on":false}' $U/dropbox/watch)" '"watch":\[\]'
ok "recherche Dropbox" "$(curl -s -H "$B" -X POST -d '{"query":"Autos"}' $U/dropbox/search)" '"folder":false'
ok "lien temporaire" "$(curl -s -H "$B" -X POST -d '{"path":"/Station Docs/Vehicles/038 - 2-JAW-708 - Ford Fusion/Expired/2026-11-12 - Contrôle technique - Autosécurité.pdf"}' $U/dropbox/link)" 'dropboxusercontent'
pkill -f "127.0.0.1:8766" || true
echo "> bureau"
ok "articles complets" "$(curl -s -H "$B" $U/docs/products)" 'Azote'
curl -s -H "$B" -X PUT -d '{"name":"Pirate","vat":"X","stationCode":"TLV","stationName":"Tel Aviv"}' $U/docs/settings/company >/dev/null
R=$(curl -s -H "$K" $U/docs/settings/company); ok "coordonnées entreprise conservées" "$R" 'Station Test'; ok "réglages station modifiables" "$R" '"stationName":"Tel Aviv"'
ok "pas de gestion des utilisateurs" "$(curl -s -H "$B" $U/auth/users)" 'dministrateur'
echo "> assistant IA"
pkill -f "127.0.0.1:8770" || true
pkill -f "127.0.0.1:8771" || true
echo "> historique"
curl -s -H "$B" -X PUT -d '{"name":"Client H-1","code":"HH"}' $U/docs/clients/h-1 >/dev/null
curl -s -H "$B" -X PATCH -d '{"code":"HX"}' $U/docs/clients/h-1 >/dev/null
curl -s -H "$B" -X POST -d '{"coll":"clients","id":"h-1","action":"mail","to":"client@example.test"}' $U/log/event >/dev/null
curl -s -H "$B" -X DELETE $U/docs/clients/h-1 >/dev/null
R=$(curl -s -H "$A" "$U/log?coll=clients&id=h-1")
ok "création notée" "$R" '"action":"create"'; ok "modification notée" "$R" '"code","HH","HX"'
ok "e-mail préparé noté" "$R" '"action":"mail"'; ok "suppression notée" "$R" '"action":"delete"'; ok "libellé" "$R" 'Client H-1'
ok "auteur noté" "$R" '"by":"Bea Bureau"'
ok "historique interdit au terrain" "$(curl -s -H "$HT" $U/log)" 'réservé'
R=$(curl -s -H "$B" "$U/log?limit=300"); ok "vue générale" "$R" '"items"'
ok "connexion notée" "$(curl -s -H "$A" "$U/log?coll=auth")" '"action":"login"'
ok "personnes" "$(curl -s -H "$B" $U/log/people)" 'Bea Bureau'
curl -s -H "$B" -X PUT -d '{"vehicleId":"veh-h","type":"Entretien"}' $U/docs/vehEvents/ev-h >/dev/null
ok "intervention dans l'historique du véhicule" "$(curl -s -H "$B" "$U/log?coll=vehicles&id=veh-h&related=1")" '"coll":"vehEvents"'
ok "session dans le profil" "$(curl -s -H "Authorization: Bearer $S" $U/auth/me)" '"expires"'
curl -s -H "$K" -X PUT -d '{"name":"Main 1"}' $U/docs/clients/c-m1 >/dev/null
curl -s -H "$K" -X PUT -d '{"name":"Main 2"}' $U/docs/clients/c-m2 >/dev/null
echo "> environnement de test"
ok "test inactif" "$(curl -s -H "$B" $U/sandbox)" '"active":false'
ok "test refusé au terrain" "$(curl -s -H "$HT" -X POST -d '{}' $U/sandbox/start)" 'bureau'
ok "test activé" "$(curl -s -H "$B" -X POST -d '{}' $U/sandbox/start)" '"active":true'
ok "test : rien n'est écrit dans Notion" "$(curl -s -H "$B" -X POST -d '{"ho":"2026-11-19-day"}' $U/notion/push)" 'Environnement de test'
ok "profil en test" "$(curl -s -H "$B" $U/auth/me)" '"sandbox":{'
ok "test : organismes et portail bloqués" "$(curl -s -H "$B" -X PATCH -d '{"portalEnabled":true}' $U/platform/settings)" 'Environnement de test'
ok "démarrage de l'application après tous les scripts (sinon page blanche en rechargeant Paramètres)" "$(tail -3 "$D/../js/dashboard.js")" 'DOMContentLoaded'
ok "widget × : la grille est reconstruite après un retrait (sinon le widget reste affiché)" "$(grep -c "el._gs \&\& el._key != null) el._key" "$D/../js/dashboard.js")" '^1$'
ok "une page en erreur ne bloque pas l'application" "$(grep -c 'This page could not be displayed' "$D/../js/core.js")" '^1$'
ok "test : copie hors ligne à part" "$(grep -c '":sbx"' "$D/../js/core.js")" '^1$'
curl -s -H "$B" -X PUT -d '{"name":"SBX-1"}' $U/docs/clients/sbx-1 >/dev/null
curl -s -H "$B" -X PATCH -d '{"name":"26/164-TEST"}' $U/docs/clients/c-m1 >/dev/null
curl -s -H "$B" -X DELETE $U/docs/clients/c-m2 >/dev/null
R=$(curl -s -H "$B" $U/docs/clients); ok "création visible en test" "$R" 'SBX-1'; ok "modification visible en test" "$R" '26/164-TEST'; no "suppression visible en test" "$R" '"id":"c-m2"'
R=$(curl -s -H "$A" $U/docs/clients); no "base principale sans création" "$R" 'SBX-1'; no "base principale non modifiée" "$R" '26/164-TEST'; ok "base principale sans suppression" "$R" '"id":"c-m2"'
ok "fiche lue dans le test" "$(curl -s -H "$B" $U/docs/clients/c-m1)" '26/164-TEST'
ok "changements du test" "$(curl -s -H "$B" "$U/changes?since=0&colls=clients")" 'SBX-1'
no "changements principaux propres" "$(curl -s -H "$A" "$U/changes?since=0&colls=clients")" 'SBX-1'
no "pas d'historique pour le test" "$(curl -s -H "$A" "$U/log?coll=clients&id=sbx-1")" 'SBX-1'
ok "nombre de changements" "$(curl -s -H "$B" $U/sandbox)" '"changes":3'
ok "test quitté" "$(curl -s -H "$B" -X POST -d '{}' $U/sandbox/stop)" '"active":false'
R=$(curl -s -H "$B" $U/docs/clients); no "création effacée" "$R" 'SBX-1'; no "modification effacée" "$R" '26/164-TEST'; ok "suppression annulée" "$R" '"id":"c-m2"'
(AI_MOCK_LOG=$T/ai.log php -S 127.0.0.1:8770 "$D/anthropic-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["ai_base","http://127.0.0.1:8770"]);' $T/t.db
ok "réservé au bureau" "$(curl -s -H "$HT" $U/assistant/status)" 'réservé au bureau'
ok "non configuré" "$(curl -s -H "$B" -X POST -d '{"messages":[{"role":"user","content":"Bonjour"}]}' $U/assistant/chat)" 'pas encore configuré'
ok "réglage admin seulement" "$(curl -s -H "$B" -X POST -d '{"key":"sk-ant-test"}' $U/assistant/config)" 'administrateurs'
curl -s -H "$A" -X POST -d '{"key":"sk-ant-bad"}' $U/assistant/config >/dev/null
ok "mauvaise clé" "$(curl -s -H "$A" -X POST -d '{}' $U/assistant/test)" 'clé API'
curl -s -H "$A" -X POST -d '{"key":"sk-ant-test","model":"claude-haiku-5-5","cap":5}' $U/assistant/config >/dev/null
ok "résumé du shift : brouillon de Huginn (terrain)" "$(curl -s -H "$HT" -X POST -d '{"ho":"2026-11-19-day","lang":"en"}' $U/assistant/shift-summary)" 'data seen'
ok "résumé du shift : shift inconnu" "$(curl -s -H "$HT" -X POST -d '{"ho":"x"}' $U/assistant/shift-summary)" 'Shift inconnu'
ok "test connexion" "$(curl -s -H "$A" -X POST -d '{}' $U/assistant/test)" '"ok":true'
R=$(curl -s -H "$B" $U/assistant/status); ok "état" "$R" '"configured":true'; ok "modèle choisi" "$R" 'claude-haiku-5-5'; no "clé jamais renvoyée" "$R" 'sk-ant-test'
R=$(curl -s -H "$B" -X POST -d '{"messages":[{"role":"user","content":"Total des factures par client ?"}]}' $U/assistant/chat)
ok "réponse avec outil" "$R" 'Résultat'; ok "agrégat calculé" "$R" 'groups'; ok "conversation renvoyée" "$R" '"tool_use_id":"tu_1"'
ok "système envoyé avec cache" "$(tail -1 $T/ai.log)" '"cache_control"'
R=$(curl -s -H "$B" -X POST -d '{"messages":[{"role":"user","content":"Un article achat PFSC ?"}]}' $U/assistant/chat); ok "articles consultables" "$R" 'PFSC'
curl -s -H "$B" -X PUT -d '{"plate":"1-ABC-123","fleetNo":"042","docs":[]}' $U/docs/vehicles/veh-t >/dev/null
printf '%%PDF-1.4 controle technique 1-ABC-123' > $T/ct.pdf
FID=$(curl -s -H "$B" -F "file=@$T/ct.pdf;type=application/pdf" $U/files | php -r '$d=json_decode(stream_get_contents(STDIN),true); echo $d["id"] ?? "";')
R=$(curl -s -H "$B" -X POST -d "{\"messages\":[{\"role\":\"user\",\"content\":\"\",\"files\":[{\"id\":\"$FID\",\"name\":\"ct.pdf\"}]}]}" $U/assistant/chat)
ok "fichier rangé par Huginn" "$R" '"op":"update"'; ok "véhicule modifié" "$R" '"id":"veh-t"'
R2=$(curl -s -H "$K" $U/docs/vehicles/veh-t); ok "document ajouté au véhicule" "$R2" "\"file\":\"$FID\""; ok "échéance CT mise à jour" "$R2" '"ctDate":"2027-11-12"'
no "contenu du fichier pas renvoyé" "$R" '"base64"'; ok "fichier gardé dans la conversation" "$R" '"name":"ct.pdf"'
ok "document envoyé à Claude" "$(grep -c '"type":"document"' $T/ai.log)" '[12]'
echo "> Huginn lit un document de pièce et prépare la réception"
prep() { curl -s -H "$B" -X POST -d "$(php -r 'echo json_encode(["messages"=>[["role"=>"user","content"=>"Receive part ".$argv[1]]]]);' "$1")" $U/assistant/chat | php -r '$d=json_decode(stream_get_contents(STDIN),true); echo $d["text"] ?? json_encode($d);'; }
rid() { sed -n 's/^Prepared: {"ok":true,"id":"\([a-z0-9]*\)".*/\1/p'; }
php -r '$i=imagecreatetruecolor(3000,2000); imagefill($i,0,0,0xffffff); imagestring($i,5,50,50,"EASA FORM 1",0); ob_start(); imagejpeg($i,null,80); $j=ob_get_clean();
  $t="Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0"; file_put_contents($argv[1], "\xFF\xD8\xFF\xE1".pack("n",strlen($t)+2).$t.substr($j,2));' $T/f1.jpg
F1=$(curl -s -H "$B" -F "file=@$T/f1.jpg;type=image/jpeg" $U/files | jget id); F2=$(curl -s -H "$B" -F "file=@$T/ct.pdf;type=application/pdf" $U/files | jget id)
curl -s -H "$B" -X POST -d "{\"messages\":[{\"role\":\"user\",\"content\":\"Read this Form 1\",\"files\":[{\"id\":\"$F1\",\"name\":\"f1.jpg\"}]}]}" $U/assistant/chat >/dev/null
ok "photo couchée : redressée pour Huginn, avec tuiles" "$(tail -1 $T/ai.log | php -r '$n=0;$s="";foreach(json_decode(stream_get_contents(STDIN),true)["messages"] as $m) foreach((array)$m["content"] as $b) if(($b["type"]??"")==="image"){ if(!$n++){[$w,$h]=getimagesizefromstring(base64_decode($b["source"]["data"]));$s="{$w}x{$h}";} } echo "$s ".($n>1?"tiles":"");')" '^1600x2400 tiles$'
curl -s -H "$B" -X PUT -d '{"dir":"in","kind":"supplier","status":"sent","pn":"HG-100-1","serial":"S999","qty":1,"unit":"EA","from":"ACME Aero","amosRef":"PO-55","to":"TLV"}' $U/docs/partMoves/pmhg >/dev/null
R=$(prep "{\"fileIds\":[\"$F1\"],\"pn\":\"hg-100-1\",\"desc\":\"Valve\",\"serial\":\"S123\",\"cert\":\"EASA Form 1\",\"certNo\":\"F1-900\",\"certStatus\":\"Repaired\",\"certDate\":\"2026-13-45\"}")
ok "réception préparée" "$R" '"ok":true'; ok "transfert attendu proposé" "$R" '"possible_transfers":\[{"moveId":"pmhg"'; ok "données manquantes signalées" "$R" '"missing":\["qty","supplier"\]'
HID=$(echo "$R" | rid); R=$(curl -s -H "$B" $U/docs/inspections/$HID)
ok "brouillon rempli" "$R" '"pn":"HG-100-1"'; ok "document joint" "$R" "\"id\":\"$F1\""; ok "marqué « lu par Huginn »" "$R" '"ai":true'; no "date impossible ignorée" "$R" '2026-13-45'; no "aucun contrôle ni décision" "$R" '"checks"\|"decision"'; ok "auteur = la personne" "$R" '"by":"Bea Bureau"'
ok "deuxième photo : pas de doublon" "$(prep "{\"fileIds\":[\"$F2\"],\"pn\":\"HG-100-1\",\"serial\":\"S123\"}")" "id=$HID"
R=$(prep "{\"id\":\"$HID\",\"fileIds\":[\"$F2\"],\"moveId\":\"pmhg\",\"serial\":\"S124\",\"qty\":1,\"supplier\":\"ACME Aero\"}")
ok "S/N différent de la fiche : signalé" "$R" '"document":"S124","inspection":"S123"'; ok "S/N différent du transfert : signalé" "$R" '"document":"S124","transfer":"S999"'
R=$(curl -s -H "$B" $U/docs/inspections/$HID); ok "valeur existante gardée" "$R" '"serial":"S123"'; ok "les deux documents sont joints" "$(echo "$R" | grep -c "$F1.*$F2")" '^1$'; ok "transfert lié" "$R" '"moveId":"pmhg"'
R=$(prep "{\"fileIds\":[\"$F2\"],\"cls\":\"tool\",\"pn\":\"TLV-T-001\",\"serial\":\"ZZ\",\"certNo\":\"C-1\"}")
ok "outil retrouvé dans le registre" "$R" '"toolId":"tq1"'; ok "S/N différent du registre : signalé" "$R" '"field":"serial","document":"ZZ","tooling_register"'; ok "résultat d'étalonnage jamais supposé" "$R" '"missing":\["supplier","calDate","calDue","calResult"\]'
ok "outil inconnu : Huginn demande" "$(prep "{\"fileIds\":[\"$F2\"],\"cls\":\"tool\",\"pn\":\"NOPE\"}")" 'possible_tools'
ok "fiche signée : Huginn ne la modifie pas" "$(prep "{\"id\":\"ri1\",\"fileIds\":[\"$F2\"]}")" 'verrouillée'
printf 'reg,arr,dep\n9H-CAZ,23:55,04:00\n' > $T/rot.csv
FID=$(curl -s -H "$B" -F "file=@$T/rot.csv;type=text/csv" $U/files | php -r '$d=json_decode(stream_get_contents(STDIN),true); echo $d["id"] ?? "";')
curl -s -H "$B" -X POST -d "{\"messages\":[{\"role\":\"user\",\"content\":\"Read this\",\"files\":[{\"id\":\"$FID\",\"name\":\"rot.csv\"}]}]}" $U/assistant/chat >/dev/null
ok "CSV lu pour Huginn" "$(grep '9H-CAZ,23:55' $T/ai.log | tail -1)" '"title":"rot.csv"'
if php -r 'exit(class_exists("ZipArchive") ? 0 : 1);'; then
  php -r '$z=new ZipArchive(); $z->open($argv[1], ZipArchive::CREATE); $z->addFromString("xl/sharedStrings.xml","<sst xmlns=\"x\"><si><t>4X-EKA</t></si><si><t>B777</t></si></sst>"); $z->addFromString("xl/workbook.xml","<workbook><sheets><sheet name=\"Fleet\"/></sheets></workbook>"); $z->addFromString("xl/worksheets/sheet1.xml","<worksheet><sheetData><row r=\"1\"><c r=\"A1\" t=\"s\"><v>0</v></c><c r=\"B1\" t=\"s\"><v>1</v></c><c r=\"C1\"><v>42</v></c></row></sheetData></worksheet>"); $z->close();' $T/fleet.xlsx
  FID=$(curl -s -H "$B" -F "file=@$T/fleet.xlsx;type=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" $U/files | php -r '$d=json_decode(stream_get_contents(STDIN),true); echo $d["id"] ?? "";')
  curl -s -H "$B" -X POST -d "{\"messages\":[{\"role\":\"user\",\"content\":\"Read this\",\"files\":[{\"id\":\"$FID\",\"name\":\"fleet.xlsx\"}]}]}" $U/assistant/chat >/dev/null
  ok "Excel lu pour Huginn" "$(grep 'Sheet Fleet' $T/ai.log | tail -1)" 'A=4X-EKA\\tB=B777\\tC=42'
fi
curl -s -H "$B" -X PUT -d '{"plate":"1-ABC-123","fleetNo":"042","docs":[]}' $U/docs/vehicles/veh-t >/dev/null
R=$(curl -s -H "$B" -X POST -d '{"messages":[{"role":"user","content":"Crée une facture"}]}' $U/assistant/chat)
ok "fiche créée par Huginn" "$R" '"op":"create"'; ok "client créé" "$R" 'Cargo Test'
ok "historique au nom de Huginn" "$(curl -s -H "$A" "$U/log?q=Huginn")" 'Huginn (pour Bea Bureau)'
R=$(curl -s -H "$B" -X POST -d '{"text":"Total des factures ?"}' $U/assistant/say); ok "fil : réponse enregistrée" "$R" '"role":"bot"'; ok "fil : sujet créé" "$R" '"title":"Total des factures ?"'
ok "fil retrouvé (autre appareil)" "$(curl -s -H "$B" $U/assistant/thread)" 'Total des factures ?'
no "fil privé" "$(curl -s -H "$A" $U/assistant/thread)" 'Total des factures ?'
curl -s -H "$B" -X POST -d '{}' $U/assistant/topic >/dev/null
R=$(curl -s -H "$B" -X POST -d '{"text":"Retiens : EXP pour Airside"}' $U/assistant/say); ok "nouveau sujet" "$R" '"title":"Retiens : EXP pour Airside"'
ok "Huginn apprend" "$(curl -s -H "$A" $U/assistant/memory)" 'Airside'
curl -s -H "$A" -X POST -d '{"text":"Bonjour"}' $U/assistant/say >/dev/null
ok "appris partagé avec l'équipe" "$(tail -1 $T/ai.log)" "EXP"
ok "mémoire réservée aux admins" "$(curl -s -H "$B" $U/assistant/memory)" 'administrateurs'
R=$(curl -s -H "$B" -X POST -d '{"text":"Longue recherche"}' $U/assistant/say)
while echo "$R" | grep -q '"more":true'; do R=$(curl -s -H "$B" -X POST -d '{"resume":true}' $U/assistant/say); done
ok "longue recherche : pas d'erreur de contexte" "$R" 'Recherche interrompue'; no "longue recherche : contexte valide" "$R" 'tool_use_id'
R=$(curl -s -H "$B" -X POST -d '{"text":"Total après la longue recherche ?"}' $U/assistant/say); ok "question suivante : contexte valide" "$R" 'Résultat'; no "question suivante : pas d'erreur" "$R" '"err":true'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["dbx_base_url","http://127.0.0.1:8771"]);' $T/t.db
(DBX_MOCK_DIR=$T/dbx php -S 127.0.0.1:8771 "$D/dropbox-mock.php" >/dev/null 2>&1 &); sleep 0.5
curl -s -H "$K" -X PUT -d '{"vehicleId":"v-1","description":"Bruit","status":"ouverte","date":"2026-11-01"}' $U/docs/faults/f-ax >/dev/null
curl -s -H "$K" -X PUT -d '{"vehicleId":"v-1","description":"Voyant","status":"ouverte","date":"2026-11-01"}' $U/docs/faults/f-ax2 >/dev/null
R=$(curl -s -H "$B" -X POST -d '{"text":"Supprime la panne Bruit"}' $U/assistant/say); ok "Huginn propose et demande confirmation" "$R" 'Rien n.est supprim'; ok "Huginn signale la panne non réparée" "$R" 'pas été réparée'
ok "rien supprimé avant la réponse" "$(curl -s -H "$K" $U/docs/faults/f-ax)" 'Bruit'
R=$(curl -s -H "$B" -X POST -d '{"text":"oui"}' $U/assistant/say); ok "après « oui » : supprimée" "$R" 'Fait : .*deleted'; ok "carte de proposition passée à Supprimé" "$R" '"op":"delete"[^}]*"state":"done"'
ok "panne supprimée" "$(curl -s -o /dev/null -w '%{http_code}' -H "$K" $U/docs/faults/f-ax)" '404'
R=$(curl -s -H "$B" -X POST -d '{"text":"Supprime vite la panne Voyant"}' $U/assistant/say); ok "confirmation dans la même réponse refusée" "$R" 'pas encore répondu'
ok "panne gardée" "$(curl -s -H "$K" $U/docs/faults/f-ax2)" 'Voyant'
R=$(curl -s -H "$B" -X POST -d '{"text":"Supprime-la"}' $U/assistant/say); ok "nouvelle demande ≠ confirmation" "$R" 'pas un « oui »'
ok "panne toujours gardée" "$(curl -s -H "$K" $U/docs/faults/f-ax2)" 'Voyant'
R=$(curl -s -H "$B" -X POST -d '{"text":"oui"}' $U/assistant/say); ok "« oui » explicite : supprimée" "$R" 'Fait : .*deleted'
R=$(curl -s -H "$B" -X POST -d '{"text":"Roster huginn 2027-01"}' $U/assistant/say); ok "Huginn : pas d'écriture directe du roster" "$R" 'mode .*dition'
R=$(curl -s -H "$B" -X POST -d '{"text":"Roster changes 2027-01"}' $U/assistant/say); ok "Huginn : roster proposé" "$R" 'new..:..D/N'
curl -s -H "$B" -X POST -d '{"text":"oui"}' $U/assistant/say >/dev/null
ok "roster de Huginn lu à sa place" "$(curl -s -H "$A" $U/docs/roster/s1_2027-01)" '"D/N"'
R=$(curl -s -H "$B" -X POST -d '{"text":"Note huginn"}' $U/assistant/say); ok "Huginn crée une note personnelle (jamais d'équipe d'office)" "$R" 'propose_share_note'
NAX=$(echo "$R" | grep -o '\\"id\\":\\"ax[0-9a-f]*' | head -1 | grep -o 'ax[0-9a-f]*')
ok "note de Huginn : personnelle de Bea" "$(curl -s -H "$B" $U/docs/notes/$NAX)" '"team":false'; ok "note de Huginn : auteur Bea" "$(curl -s -H "$B" $U/docs/notes/$NAX)" '"owner":"u3"'
R=$(curl -s -H "$B" -X POST -d '{"text":"Partage la note='$NAX'"}' $U/assistant/say); ok "partage proposé, rien changé" "$R" 'Rien n.est chang'
ok "toujours personnelle avant le oui" "$(curl -s -H "$B" $U/docs/notes/$NAX)" '"team":false'
R=$(curl -s -H "$B" -X POST -d '{"text":"oui"}' $U/assistant/say); ok "après « oui » : note d'équipe" "$(curl -s -H "$A" $U/docs/notes/$NAX)" '"team":true'
R=$(curl -s -H "$B" -X POST -d '{"text":"Joins fichier note='$NAX' file='$FID'"}' $U/assistant/say); ok "Huginn joint un fichier à une note" "$R" 'Joint : .*ok'
# Parts Stock : Huginn bouge le stock avec les mêmes règles ; comptage et rebut après un « oui » ; jamais de sortie de quarantaine
hst() { curl -s -H "$B" -X POST -d "$(php -r 'echo json_encode(["text"=>"Stock ".$argv[1]]);' "$1")" $U/assistant/say; }
R=$(hst "{\"action\":\"issue\",\"lotId\":\"$A1\",\"qty\":1,\"kind\":\"aircraft\",\"reg\":\"9H-CAZ\"}"); ok "Huginn sort une pièce pour un avion" "$R" '"op":"stock"'; ok "stock : 3 après Huginn" "$(sfld $A1 qty)" '^3$'
ok "stock : mouvement marqué Huginn" "$(curl -s -H "$B" $U/docs/stockTx)" '"reg":"9H-CAZ"[^}]*"ai":true\|"ai":true[^}]*"reg":"9H-CAZ"'
R=$(hst "{\"action\":\"move\",\"lotId\":\"$A1\",\"qty\":1,\"location\":\"NOWHERE\"}"); ok "Huginn : emplacement inconnu, il demande" "$R" 'Emplacement inconnu'
R=$(hst "{\"action\":\"move\",\"lotId\":\"$A1\",\"qty\":1,\"location\":\"main-q\",\"reason\":\"Bag open\"}"); ok "Huginn met en quarantaine" "$R" '"op":"stock"'
AH=$(curl -s -H "$B" $U/docs/stock | php -r 'foreach (json_decode(stream_get_contents(STDIN),true)["docs"] as $x) if ($x["data"]["cond"]==="Q" && $x["data"]["qty"]>0 && $x["data"]["pn"]==="ST-PN") { echo $x["id"]; break; }')
R=$(hst "{\"action\":\"move\",\"lotId\":\"$AH\",\"qty\":1,\"location\":\"MAIN-A-1-1\",\"reason\":\"ok\"}"); ok "Huginn ne libère jamais une quarantaine" "$R" '"reply":"Stock : {[^}]*does not release a part'; ok "stock : toujours en quarantaine" "$(sfld $AH qty)" '^1$'
R=$(hst "{\"action\":\"issue\",\"lotId\":\"$A1\",\"qty\":1,\"kind\":\"scrap\",\"reason\":\"Damaged\"}"); ok "Huginn : rebut proposé, rien fait" "$R" 'Rien n.est enregistr'; ok "stock : rien changé avant le oui" "$(sfld $A1 qty)" '^2$'
curl -s -H "$B" -X POST -d '{"text":"oui"}' $U/assistant/say >/dev/null; ok "stock : au rebut après le oui" "$(sfld $A1 qty)" '^1$'
# Parts Transfers : Huginn joint une photo (WhatsApp) au transfert ; avion reconnu par le vol du shift
curl -s -H "$A" -X PUT -d '{"ho":"2026-12-09-day","kind":"visit","reg":"9H-CAZ","flight":"5C770","notes":"DEP 5C773 to HAJ"}' $U/docs/shiftItems/vcaz >/dev/null
curl -s -H "$A" -X PUT -d '{"dir":"out","kind":"station","status":"prep","pn":"PN-1","flight":"5C773","fltDate":"2026-12-09","files":[]}' $U/docs/partMoves/pmx >/dev/null
R=$(curl -s -H "$B" -X POST -d '{"text":"Joins photo transfert pm=pmx file='$FID'"}' $U/assistant/say)
curl -s -H "$B" -X POST -d '{"text":"Liste mes véhicules"}' $U/assistant/say >/dev/null
R=$(curl -s -H "$B" -X POST -d '{"text":"Et en anglais ?"}' $U/assistant/say); ok "Huginn garde les résultats de la question précédente" "$R" 'SEEN previous result'
# Huginn suit un vol en direct (FR24) et mesure le retard sur les heures locales du leg Travel (LGG 07:00 LT = 06:00Z → MUC 08:00 LT = 07:00Z)
(php -S 127.0.0.1:8773 "$D/fr24-mock.php" >/dev/null 2>&1 &); pkill -f "127.0.0.1:8778" || true; (php -S 127.0.0.1:8778 "$D/adb-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["adb_base","http://127.0.0.1:8778"]);' $T/t.db
curl -s -H "$A" -X PUT -d '{"kind":"flight","role":"pos","staffId":"s1","date":"2026-12-08","from":"LGG","to":"MUC","legs":[{"date":"2026-12-08","from":"LGG","to":"MUC","flightNo":"LH2001","dep":"07:00","arr":"08:00"}]}' $U/docs/travel/flx >/dev/null
R=$(curl -s -H "$B" -X POST -d '{"text":"Mon vol a du retard ?"}' $U/assistant/say)
ok "Huginn : vol atterri, retard mesuré sur le leg Travel" "$R" 'LH2001.*landed.*departure_delay.*+0h00.*arrival_delay.*+0h10'
ok "Huginn : vol en vol avec ETA" "$R" 'LH1234.*airborne.*eta_utc.*2026-12-08 10:05Z'
ok "Huginn : vol pas vu" "$R" 'LH9.*not_departed_or_not_seen'
ok "Huginn : horaire officiel et heure estimée (AeroDataBox)" "$R" 'schedule.*Delayed.*scheduled_local.*2026-12-08 07:00.*estimated_local.*2026-12-08 07:47.*gate.*A41.*departure_delay.*+0h47'
TD=$(date -u +%F)
R=$(curl -s -H "$HT" -X POST -d "{\"items\":[{\"flight\":\"LH 2001\",\"date\":\"$TD\"}]}" $U/fr24/schedules)
ok "écrans : horaire officiel en UTC (AeroDataBox)" "$R" "\"LH2001.$TD\":.*\"scheduled_utc\":\"${TD}T06:00:00Z\".*\"estimated_utc\":\"${TD}T06:47:00Z\""
# Flight Check (dashboard widget): one registration, FR24 + ADS-B Exchange + AeroDataBox merged, each value with its source
pgrep -f "127.0.0.1:8777" >/dev/null || { (php -S 127.0.0.1:8777 "$D/adsbx-mock.php" >/dev/null 2>&1 &); sleep 0.5; }
R=$(curl -s -H "$HT" -X POST -d '{"reg":"9h-caz","station":"TLV"}' $U/fr24/check)
ok "Flight Check : en vol, position la plus récente (FR24)" "$R" '"position":{"lat":34.5,"lon":28,.*"src":"FR24".*"where":"Airborne LGG → TLV"'
ok "Flight Check : autres sources de position" "$R" '"also":\["AeroDataBox","ADSBx"\]'
ok "Flight Check : distance de la station" "$R" '"dist_km":6[0-9][0-9]'
ok "Flight Check : vol en cours fusionné FR24 + AeroDataBox" "$R" '"current":{"flight":"5C770".*"src":\["FR24","AeroDataBox"\].*"arr":{"est":{"utc":"[^"]*","src":"FR24"},"sched".*"delay":"+0h'
ok "Flight Check : dernier vol (FR24)" "$R" '"last":{"flight":"5C771","from":"TLV","to":"LGG"'
ok "Flight Check : prochain vol et porte (AeroDataBox)" "$R" '"next":{"flight":"5C773","from":"TLV","to":"HAJ".*"gate":"C7"'
ok "Flight Check : type d'avion" "$R" '"type":"Boeing 747-8F"'
ok "Flight Check : immat courte CAZ = 9H-CAZ" "$(curl -s -H "$HT" -X POST -d '{"reg":"caz"}' $U/fr24/check)" '"reg":"9H-CAZ"'
ok "Flight Check : immat courte inconnue" "$(curl -s -H "$HT" -X POST -d '{"reg":"QQQ"}' $U/fr24/check)" 'Unknown aircraft QQQ'
ok "Flight Check : bannière en vol" "$R" '"status":{"kind":"air","from":"LGG","to":"TLV"}'
ok "Flight Check : bannière au sol à la station (ADSBx)" "$(curl -s -H "$HT" -X POST -d '{"reg":"OO-NOP","station":"TLV"}' $U/fr24/check)" '"status":{"kind":"ground","airport":"TLV","atStation":true}'
R2=$(curl -s -H "$HT" -X POST -d '{"q":"lh 1234","station":"TLV"}' $U/fr24/check); ok "Flight Check : par numéro de vol (en vol, FR24)" "$R2" '"reg":"D-AIZA".*"searched":{"flight":"LH1234","reg":"D-AIZA","via":"FR24"}'
ok "Flight Check : par numéro de vol (vol terminé)" "$(curl -s -H "$HT" -X POST -d '{"q":"LH2001"}' $U/fr24/check)" '"reg":"D-AIBA"'
ok "Flight Check : numéro de vol inconnu" "$(curl -s -H "$HT" -X POST -d '{"q":"ZZ999"}' $U/fr24/check)" 'No aircraft found for flight ZZ999'
R3=$(curl -s -H "$HT" -X POST -d '{"q":"5C983","station":"TLV"}' $U/fr24/check)
ok "Flight Check : vol au-dessus de l'océan (pas vu en direct, AeroDataBox)" "$R3" '"current":{"flight":"5C983","from":"TLV","to":"JFK".*"unseen":true.*"last":{"flight":"5C900"'
ok "Flight Check : bannière en vol hors couverture" "$R3" '"status":{"kind":"air","from":"TLV","to":"JFK","unseen":true}'
ok "Flight Check : immatriculation invalide" "$(curl -s -H "$HT" -X POST -d '{"reg":"??"}' $U/fr24/check)" 'Invalid registration'
no "Flight Check : aucune clé renvoyée" "$R" 'fr24-good\|adsbx-good'
pkill -f "127.0.0.1:8773" || true; pkill -f "127.0.0.1:8778" || true
R=$(curl -s -H "$B" -X POST -d '{"text":"Crée le Flying Spanner client=c-001 file='$FID'"}' $U/assistant/say); ok "Huginn crée un vol Flying Spanner avec ses étapes" "$R" 'Vol : .*ok'
R=$(curl -s -H "$A" "$U/docs/travel"); ok "vol Flying Spanner : 2 étapes, avion, fichier joint" "$R" '"role":"fs".*"reg":"4X-ICA".*"legs":.."date":"2026-12-09","from":"TLV","to":"NMI","airline":"","flightNo":"5C847".*"to":"HKG"' 
ok "vol Flying Spanner : GENDEC joint" "$R" '"files":.."id":"'$FID'"'
FSID=$(curl -s -H "$A" "$U/docs/travel" | php -r '$d=json_decode(stream_get_contents(STDIN),true); foreach ($d["docs"] ?? $d as $k => $x) { if (($x["data"]["reg"] ?? "")==="4X-ICA") { echo $x["id"]; break; } }')
R=$(curl -s -H "$B" -X POST -d '{"text":"Relis le voyage voyage='$FSID'"}' $U/assistant/say); ok "Huginn voit les fichiers du voyage" "$R" "Voyage : .*fileId.....$FID"
R=$(curl -s -H "$B" -X POST -d '{"text":"Mets sur le leg voyage='$FSID' leg=NMI-HKG file='$FID'"}' $U/assistant/say); ok "Huginn joint un fichier au leg NMI-HKG" "$R" 'Leg : .*ok'
R=$(curl -s -H "$A" "$U/docs/travel/$FSID"); ok "fichier sur le leg NMI-HKG" "$R" '"from":"NMI","to":"HKG"[^]]*"files":.."id":"'$FID'"'
no "fichier déplacé du voyage entier vers le leg" "$(echo "$R" | php -r '$d=json_decode(stream_get_contents(STDIN),true); $d=$d["data"] ?? $d["doc"]["data"] ?? $d; echo json_encode($d["files"] ?? []);')" "$FID"
R=$(curl -s -H "$B" -X POST -d '{"text":"Relis le voyage voyage='$FSID'"}' $U/assistant/say); ok "Huginn voit le fichier du leg" "$R" "Voyage : .*HKG.*files.*fileId.....$FID"
ok "leg inconnu refusé avec la liste des legs" "$(curl -s -H "$B" -X POST -d '{"text":"Mets sur le leg voyage='$FSID' leg=BOM-NMI file='$FID'"}' $U/assistant/say)" 'introuvable.*1 TLV-NMI 5C847'
ok "photo dans le transfert" "$(curl -s -H "$A" $U/docs/partMoves/pmx)" "\"id\":\"$FID\""
ok "transfert : avion reconnu par le vol" "$(curl -s -H "$B" -X POST -d '{"text":"Pièce à bord de CAZ"}' $U/assistant/say)" 'aircraftFromShift.....9H-CAZ'
ok "transfert : photo visible pour Huginn (fileId)" "$(tail -1 $T/ai.log)" "$FID"
ok "pièce jointe dans la note" "$(curl -s -H "$B" $U/docs/notes/$NAX)" '"files":\[{"id":"'$FID'"'
curl -s -H "$B" -X PUT -d '{"title":"Perso Bea","body":"secret"}' $U/docs/notes/n0 >/dev/null
R=$(curl -s -H "$A" -X POST -d '{"text":"Montre la note"}' $U/assistant/say); ok "Huginn ne voit pas la note personnelle d'un autre" "$R" 'Vu : .*Introuvable'
R=$(curl -s -H "$B" -X POST -d '{"text":"Cherche le CT dans Dropbox"}' $U/assistant/say); ok "Huginn lit un PDF Dropbox" "$R" 'Lu : text,document'
# fichier joint gardé pour les questions suivantes (import par lots : « oui » pour le lot 2) et relisible
printf '%%PDF-1.4 schedule 4X-ICA 5C901' > $T/sched.pdf
SF=$(curl -s -H "$B" -F "file=@$T/sched.pdf;type=application/pdf" $U/files | php -r '$d=json_decode(stream_get_contents(STDIN),true); echo $d["id"] ?? "";')
curl -s -H "$B" -X POST -d "{\"text\":\"Crée les rotations\",\"files\":[{\"id\":\"$SF\",\"name\":\"sched.pdf\"}]}" $U/assistant/say >/dev/null
curl -s -H "$B" -X POST -d '{"text":"Lot deux OK"}' $U/assistant/say >/dev/null
ok "PDF toujours lu à la question suivante" "$(tail -1 $T/ai.log | grep -o '"type":"document"' | head -1)" '"type":"document"'
ok "fichier listé dans la consigne" "$(tail -1 $T/ai.log)" "sched.pdf · fileId $SF"
ok "Huginn relit le fichier joint" "$(curl -s -H "$B" -X POST -d "{\"text\":\"Relis fichier=$SF\"}" $U/assistant/say)" 'Relu : document'
ok "fichier étranger à la conversation refusé" "$(curl -s -H "$B" -X POST -d '{"text":"Relis fichier=abcdef0123"}' $U/assistant/say)" 'inconnu dans cette conversation'
no "fichier lu non gardé dans le fil" "$(php -r '$p=new PDO("sqlite:".$argv[1]); echo $p->query("SELECT data FROM ways_ai_thread")->fetchAll(PDO::FETCH_COLUMN) ? implode("", $p->query("SELECT data FROM ways_ai_thread")->fetchAll(PDO::FETCH_COLUMN)) : "";' $T/t.db)" 'JVBERi0'
ok "consommation suivie" "$(curl -s -H "$B" $U/assistant/status)" '"questions":52'
# gestion de fatigue : Huginn dit son état ; seul un administrateur la désactive ; les seuils et les autres paramètres sont gardés
curl -s -H "$A" -X PATCH -d '{"fatigue":{"maxDuty":12}}' $U/docs/settings/company >/dev/null
fat() { curl -s -H "$1" -X POST -d "{\"text\":\"Fatigue $2\"}" $U/assistant/say; }
ok "fatigue : active par défaut" "$(fat "$B" '?')" 'fatigue_management[^a-z]*on'
ok "fatigue : le bureau ne la désactive pas par Huginn" "$(fat "$B" off)" 'Seul un administrateur'
no "fatigue : rien changé" "$(curl -s -H "$A" $U/docs/settings/company)" '"off":true'
ok "fatigue : désactivée par un administrateur" "$(fat "$A" off)" '"op":"setting"'
R=$(curl -s -H "$A" $U/docs/settings/company); ok "fatigue : seuils gardés" "$R" '"fatigue":{"maxDuty":12,"off":true}'; ok "fatigue : autres paramètres gardés" "$R" 'Station Test'
ok "fatigue : réactivée" "$(fat "$A" on)" 'fatigue_management[^a-z]*on'
ok "fatigue : enregistrée active" "$(curl -s -H "$A" $U/docs/settings/company)" '"off":false'
echo "> notes"
curl -s -H "$B" -X PUT -d '{"title":"Code portail","body":"1234","owner":"autre"}' $U/docs/notes/n1 >/dev/null
ok "note personnelle : auteur imposé" "$(curl -s -H "$B" $U/docs/notes/n1)" '"owner":"u3"'
no "note personnelle invisible des autres (liste)" "$(curl -s -H "$A" $U/docs/notes)" 'Code portail'
ok "note personnelle invisible des autres (fiche)" "$(curl -s -o /dev/null -w '%{http_code}' -H "$A" $U/docs/notes/n1)" '404'
ok "note personnelle non modifiable par un autre" "$(curl -s -H "$A" -X PUT -d '{"title":"x"}' $U/docs/notes/n1)" 'quelqu.un d.autre'
ok "sauvegarde (clé d'API) : toutes les notes" "$(curl -s -H "$K" $U/docs/notes)" 'Code portail'
curl -s -H "$B" -X PATCH -d '{"team":true}' $U/docs/notes/n1 >/dev/null
ok "note d'équipe visible de tous" "$(curl -s -H "$A" $U/docs/notes)" 'Code portail'
ok "note d'équipe : seul l'auteur la rend personnelle" "$(curl -s -H "$A" -X PATCH -d '{"team":false}' $U/docs/notes/n1)" 'Seul son auteur'
REVN=$(curl -s -H "$A" "$U/changes?since=0&colls=notes" | php -r 'echo json_decode(stream_get_contents(STDIN))->rev;')
curl -s -H "$B" -X PATCH -d '{"team":false}' $U/docs/notes/n1 >/dev/null
ok "redevenue personnelle : retirée chez les autres" "$(curl -s -H "$A" "$U/changes?since=$REVN&colls=notes")" '"id":"n1"[^}]*"deleted":true'
no "historique : contenu d'une note personnelle jamais montré" "$(curl -s -H "$A" "$U/log?coll=notes")" '"1234"'
echo "> préférences personnelles"
ok "préférences : les siennes" "$(curl -s -H "$B" -X PUT -d '{"dash":[{"id":"faults"}]}' $U/docs/userPrefs/p-u3)" '"ok":true'
ok "préférences : pas celles d'un autre" "$(curl -s -H "$A" -X PUT -d '{"dash":[]}' $U/docs/userPrefs/p-u3)" 'autre utilisateur'
no "préférences : invisibles des autres" "$(curl -s -H "$A" $U/docs/userPrefs)" 'faults'
ok "préférences : visibles de soi" "$(curl -s -H "$B" $U/docs/userPrefs)" 'faults'
echo "> whatsapp"
(META_MOCK_LOG=$T/meta.log php -S 127.0.0.1:8772 "$D/meta-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["wa_base_url","http://127.0.0.1:8772"]);' $T/t.db
ok "WhatsApp réservé aux admins" "$(curl -s -H "$B" $U/whatsapp/status)" 'administrateurs'
R=$(curl -s -H "$A" $U/whatsapp/status); ok "adresse du webhook" "$R" 'whatsapp\/webhook'; ok "jeton de vérification créé" "$R" '"verify":"[0-9a-f]\{24\}"'
VT=$(echo "$R" | php -r 'echo json_decode(stream_get_contents(STDIN),true)["verify"];')
R=$(curl -s -H "$A" -X POST -d '{"token":"EAAtest","phoneId":"123","wabaId":"456","secret":"apps3cret"}' $U/whatsapp/config); ok "WhatsApp configuré" "$R" '"configured":true'; no "jeton jamais renvoyé" "$R" 'EAAtest'; no "secret jamais renvoyé" "$R" 'apps3cret'
ok "test du numéro" "$(curl -s -H "$A" -X POST -d '{}' $U/whatsapp/test)" '+32 470 99 88 77'
ok "enregistrement avec PIN" "$(curl -s -H "$A" -X POST -d '{}' $U/whatsapp/register)" '"registered":true'; ok "PIN à 6 chiffres envoyé" "$(cat $T/meta.log)" '"pin":"[0-9]\{6\}"'
ok "webhook : mauvais jeton refusé" "$(curl -s "$U/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=faux&hub.challenge=42")" 'forbidden'
ok "webhook : vérification Meta" "$(curl -s "$U/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=$VT&hub.challenge=4242")" '^4242$'
wa() { local body="$1"; local sig=$(printf '%s' "$body" | openssl dgst -sha256 -hmac apps3cret | sed 's/^.* //'); curl -s -X POST -H "X-Hub-Signature-256: sha256=$sig" -H 'Content-Type: application/json' --data-binary "$body" $U/whatsapp/webhook; }
wamsg() { echo '{"object":"whatsapp_business_account","entry":[{"id":"456","changes":[{"field":"messages","value":{"messaging_product":"whatsapp","metadata":{"phone_number_id":"123"},"contacts":[{"wa_id":"'$1'","profile":{"name":"Test"}}],"messages":[{"from":"'$1'","id":"'$2'","timestamp":"1","type":"text","text":{"body":"'$3'"}}]}}]}]}'; }
ok "webhook : signature fausse refusée" "$(curl -s -X POST -H 'X-Hub-Signature-256: sha256=00' -d '{}' $U/webhook 2>/dev/null; curl -s -X POST -H 'X-Hub-Signature-256: sha256=00' -d '{}' $U/whatsapp/webhook)" 'bad signature'
: > $T/meta.log
ok "webhook accepté" "$(wa "$(wamsg 32499000111 wamid.U1 'Bonjour, prix ?')")" '"ok":true'; sleep 1
ok "inconnu : réponse automatique" "$(cat $T/meta.log)" 'reserved for the station team'; ok "inconnu : réponse au bon numéro" "$(cat $T/meta.log)" '"to":"32499000111"'
wa "$(wamsg 32499000111 wamid.U2 'Encore moi')" >/dev/null; sleep 1
ok "inconnu : une seule réponse par semaine" "$(grep -c 'reserved for the station' $T/meta.log)" '^1$'
ok "inconnus visibles par l'admin" "$(curl -s -H "$A" $U/whatsapp/status)" 'Encore moi'
: > $T/meta.log
curl -s -H "$A" -X POST -d '{"contacts":[{"num":"0475 12 34 56","kind":"user","ref":"u3","name":"Bea Bureau"}]}' $U/whatsapp/contacts >/dev/null
ok "numéro de l'équipe normalisé" "$(curl -s -H "$A" $U/whatsapp/status)" '"num":"32475123456"'
: > $T/meta.log
wa "$(wamsg 32475123456 wamid.D1 'Combien de véhicules ?')" >/dev/null; sleep 2
R=$(cat $T/meta.log); ok "membre reconnu par son GSM : Huginn répond" "$R" '"to":"32475123456"'; ok "« en train d'écrire »" "$R" 'typing_indicator'; no "pas de réponse « inconnu » au membre" "$R" 'réservé'
: > $T/meta.log
wa "$(wamsg 32475123456 wamid.D1 'Combien de véhicules ?')" >/dev/null; sleep 1
ok "message en double ignoré" "$(cat $T/meta.log | wc -l | tr -d ' ')" '^0$'
IMG='{"object":"whatsapp_business_account","entry":[{"id":"456","changes":[{"field":"messages","value":{"messaging_product":"whatsapp","metadata":{"phone_number_id":"123"},"contacts":[{"wa_id":"32475123456","profile":{"name":"Bea"}}],"messages":[{"from":"32475123456","id":"wamid.B1","timestamp":"1","type":"image","image":{"id":"media-1","mime_type":"image/jpeg","caption":"Carte verte"}}]}}]}]}'
wa "$IMG" >/dev/null; sleep 2
ok "photo reçue et gardée dans l'ERP" "$(php -r '$p=new PDO("sqlite:".$argv[1]); echo $p->query("SELECT created_by FROM ways_files WHERE created_by=\"WhatsApp\"")->fetchColumn();' $T/t.db)" 'WhatsApp'
ok "même fil que dans l'ERP pour Bea" "$(curl -s -H "$B" $U/assistant/thread)" 'Carte verte'
ok "réponse envoyée à Bea" "$(cat $T/meta.log)" '"to":"32475123456"'
: > $T/meta.log
# toute personne de Staff avec un numéro peut écrire à Huginn, sans être dans la liste (sans compte : droits terrain)
curl -s -H "$A" -X PUT -d '{"name":"Wa Staff","function":"mechanic","phone":"050-777-8899"}' $U/docs/staff/swa >/dev/null
wa "$(wamsg 972507778899 wamid.S1 'Bonjour Huginn')" >/dev/null; sleep 2
R=$(cat $T/meta.log); ok "Staff reconnu par son numéro (050… = Israël) : Huginn répond" "$R" '"to":"972507778899"'; no "pas de réponse « inconnu » au Staff" "$R" 'reserved for the station'
wa "$(wamsg 972507778899 wamid.S3 "Receive part {\\\"fileIds\\\":[\\\"$F1\\\"],\\\"pn\\\":\\\"WA-1\\\",\\\"serial\\\":\\\"W1\\\"}")" >/dev/null; sleep 2
ok "terrain sur WhatsApp : réception préparée" "$(curl -s -H "$A" "$U/docs/inspections" | grep -o '"pn":"WA-1"' | head -1)" 'WA-1'
curl -s -H "$A" -X PATCH -d '{"active":false}' $U/docs/staff/swa >/dev/null; : > $T/meta.log
wa "$(wamsg 972507778899 wamid.S2 'Encore moi')" >/dev/null; sleep 1
ok "Staff parti : traité comme inconnu" "$(cat $T/meta.log)" 'reserved for the station'
VO='{"object":"whatsapp_business_account","entry":[{"id":"456","changes":[{"field":"messages","value":{"messaging_product":"whatsapp","metadata":{"phone_number_id":"123"},"messages":[{"from":"32475123456","id":"wamid.B2","timestamp":"1","type":"audio","audio":{"id":"media-2"}}]}}]}]}'
wa "$VO" >/dev/null; sleep 1; ok "message vocal sans clé : explication" "$(tail -1 $T/meta.log)" 'voice messages yet'
(OAI_MOCK_LOG=$T/oai.log php -S 127.0.0.1:8781 "$D/openai-mock.php" >/dev/null 2>&1 &); sleep 0.5
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["stt_base_url","http://127.0.0.1:8781"]);' $T/t.db
R=$(curl -s -H "$A" -X POST -d '{"voiceKey":"sk-test","voiceReply":true,"voiceName":"nova"}' $U/whatsapp/config); ok "clé OpenAI enregistrée" "$R" '"keyHint":"…test"'; no "clé OpenAI jamais renvoyée" "$R" 'sk-test'; ok "réponse vocale activée" "$R" '"reply":true,"voiceName":"nova"'
no "clé vocale réservée aux admins" "$(curl -s -H "$B" -X POST -d '{"voiceKey":"sk-x"}' $U/whatsapp/config)" '"ok":true'
: > $T/meta.log
wa "${VO/wamid.B2/wamid.B3}" >/dev/null; sleep 2
ok "vocal transcrit par OpenAI (ogg)" "$(cat $T/oai.log)" '"stt":"gpt-4o-mini-transcribe","name":"voice.ogg","type":"audio.\{1,2\}ogg"'
ok "transcription montrée dans la réponse" "$(cat $T/meta.log)" '🎙️ _Combien de véhicules'
ok "même fil que dans l'outil (transcription)" "$(curl -s -H "$B" $U/assistant/thread)" 'Voice message, transcribed'
ok "réponse vocale synthétisée (voix choisie, opus)" "$(cat $T/oai.log)" '"voice":"nova".*"response_format":"opus"'
ok "réponse vocale envoyée en note vocale" "$(cat $T/meta.log)" '"type":"audio","audio":{"id":"up-[0-9]*","voice":true}'
curl -s -H "$A" -X POST -d '{"voiceKey":"sk-bad"}' $U/whatsapp/config >/dev/null; : > $T/meta.log
wa "${VO/wamid.B2/wamid.B4}" >/dev/null; sleep 2
ok "clé refusée : explication à la personne" "$(cat $T/meta.log)" 'could not understand your voice message (OpenAI key refused'
ok "clé retirée" "$(curl -s -H "$A" -X POST -d '{"voiceKeyRemove":true}' $U/whatsapp/config)" '"keyHint":null'
pkill -f "127.0.0.1:8781" || true
: > $T/meta.log
R=$(curl -s -H "$B" -X POST -d '{"text":"Envoie-moi la photo"}' $U/assistant/say); ok "Huginn envoie un fichier sur WhatsApp" "$R" 'Envoi : .*\\"ok\\":true'
ok "fichier téléversé chez Meta" "$(cat $T/meta.log)" 'upload":"image'; ok "fichier envoyé à Bea seulement" "$(cat $T/meta.log)" '"to":"32475123456","type":"image"'
R=$(curl -s -H "$A" -X POST -d '{"text":"Envoie-moi la photo"}' $U/assistant/say); ok "sans numéro WhatsApp : explication" "$R" 'know your WhatsApp number'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->exec("UPDATE ways_kv SET v=\"1\" WHERE k=\"wa_in:32475123456\"");' $T/t.db
R=$(curl -s -H "$B" -X POST -d '{"text":"Envoie-moi encore la photo"}' $U/assistant/say); ok "après 24 h : explication" "$R" '24 h'
# message à un collègue (demandé à Huginn) : confirmation, fenêtre de 24 h, modèle
R=$(curl -s -H "$A" -X POST -d '{"text":"Dis à Bea de passer au garage"}' $U/assistant/say); ok "hors 24 h sans modèle : explication" "$R" 'doit cr'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["wa_in:32475123456",(string)time()]);' $T/t.db
: > $T/meta.log
R=$(curl -s -H "$A" -X POST -d '{"text":"Dis à Bea de passer au garage"}' $U/assistant/say); ok "message préparé, rien envoyé" "$R" 'Rien n.est envoy'; no "rien parti avant le oui" "$(cat $T/meta.log)" 'Passe au garage'
R=$(curl -s -H "$A" -X POST -d '{"text":"oui"}' $U/assistant/say); ok "envoyé après oui" "$R" 'Message WhatsApp envoy'
ok "texte signé de l'expéditeur, au bon numéro" "$(cat $T/meta.log)" '"to":"32475123456","type":"text","text":{"preview_url":false,"body":"💬 \*Message from .*lise Dupont\* (via Huginn):'
ok "contexte gardé pour la réponse de Bea" "$(php -r '$p=new PDO("sqlite:".$argv[1]); echo $p->query("SELECT v FROM ways_kv WHERE k=\"wa_relay:32475123456\"")->fetchColumn();' $T/t.db)" 'Passe au garage'
R=$(curl -s -H "$A" -X POST -d '{"create":1}' $U/whatsapp/template); ok "modèle créé chez Meta" "$(cat $T/meta.log)" '"category":"UTILITY"'
R=$(curl -s -H "$A" -X POST -d '{}' $U/whatsapp/template); ok "modèle approuvé" "$R" '"status":"APPROVED"'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->exec("UPDATE ways_kv SET v=\"1\" WHERE k=\"wa_in:32475123456\"");' $T/t.db
: > $T/meta.log
curl -s -H "$A" -X POST -d '{"text":"Dis à Bea de passer au garage"}' $U/assistant/say >/dev/null
R=$(curl -s -H "$A" -X POST -d '{"text":"oui"}' $U/assistant/say); ok "hors 24 h : envoyé par le modèle" "$R" 'par le mod'
ok "modèle avec nom et texte" "$(cat $T/meta.log)" '"type":"template","template":{"name":"team_message"'
# roster officiel Excel déposé à Huginn : résumé, permission (« mode édition » de Huginn), puis écriture
if php -r 'exit(class_exists("ZipArchive") ? 0 : 1);'; then
  php test/roster-fixture.php $T/roster.xlsx
  FID=$(curl -s -H "$A" -F "file=@$T/roster.xlsx;type=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" $U/files | php -r '$d=json_decode(stream_get_contents(STDIN),true); echo $d["id"] ?? "";')
  R=$(curl -s -H "$A" -X POST -d "{\"text\":\"\",\"files\":[{\"id\":\"$FID\",\"name\":\"TLV Roster OFFICIAL.xlsx\"}]}" $U/assistant/say)
  ok "roster Excel reconnu (onglet OFFICIAL)" "$(grep 'ROSTER au format' $T/ai.log | tail -1)" 'TLV-2026 OFFICIAL-Bis'
  ok "roster : résumé, rien écrit" "$R" 'mode .*dition'; ok "roster : personne reconnue" "$R" 'Marc Terrain'; ok "roster : absent de Personnel signalé" "$R" 'Unknown Guy'
  ok "roster : aperçu converti" "$R" '1-3 D/N · 4 T · 5 E · 6 CGN \[Flying Spanner\] · 7 D/N'; ok "roster : code inconnu signalé" "$R" 'XYZQ'
  no "roster : rien avant le oui" "$(curl -s -H "$A" $U/docs/roster/s1_2026-11)" 'CGN'
  R=$(curl -s -H "$A" -X POST -d '{"text":"oui"}' $U/assistant/say); ok "roster écrit après oui" "$R" 'rosterMonthsWritten'
  V=$(curl -s -H "$A" $U/docs/roster/s1_2026-11); ok "roster : cadre noir = Flying Spanner" "$V" '"6":{"c":"CGN","duty":"fm"}'; ok "roster : cadre bleu = outstation" "$V" '"9":{"c":"BOM","duty":"out"}'; ok "roster : remarque gardée" "$V" 'D/N !!'
  ok "roster : décembre (T+D → D)" "$(curl -s -H "$A" $U/docs/roster/s2_2026-12)" '"2":{"c":"D","note":"T+D"}'
fi
R=$(curl -s -H "$A" -X POST -d '{"text":"Roster direct"}' $U/assistant/say); ok "roster : pas d'écriture directe par Huginn" "$R" 'mode .*dition'
R=$(curl -s -H "$A" -X POST -d '{"text":"Mets Marc OFF"}' $U/assistant/say); ok "roster : changement proposé" "$R" 'new..:..OFF'
R=$(curl -s -H "$A" -X POST -d '{"text":"oui"}' $U/assistant/say); ok "roster : changement écrit après oui" "$(curl -s -H "$A" $U/docs/roster/s1_2026-11)" '"21":{"c":"OFF"}'
# planning lu dans une capture (rotations) : proposition, puis création après oui
R=$(curl -s -H "$A" -X POST -d '{"text":"Planning rotations"}' $U/assistant/say); ok "rotations lues, rien créé" "$R" '2026-11-24-day'; ok "heure locale calculée" "$R" '18:30'
no "pas de visite avant le oui" "$(curl -s -H "$A" $U/docs/shiftItems)" '4X-ICA'
R=$(curl -s -H "$A" -X POST -d '{"text":"oui"}' $U/assistant/say); ok "rotations créées après oui" "$R" 'Fait'
V=$(curl -s -H "$A" $U/docs/shiftItems); ok "visite créée dans le bon shift" "$V" '"ho":"2026-11-24-day"'; ok "arrivée UTC gardée" "$V" '"arr":"16:30"'
R=$(curl -s -H "$A" -X POST -d '{"text":"Planning rotations"}' $U/assistant/say); ok "doublon détecté" "$R" 'duplicateOf'
pkill -f "127.0.0.1:8772" || true
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["ai_usage_".gmdate("Y-m"),json_encode(["in"=>0,"out"=>0,"usd"=>9,"q"=>3])]);' $T/t.db
ok "plafond mensuel" "$(curl -s -H "$B" -X POST -d '{"messages":[{"role":"user","content":"Encore ?"}]}' $U/assistant/chat)" 'Plafond mensuel'
pkill -f "127.0.0.1:8770" || true
echo "> shift → roster"
curl -s -H "$A" -X PUT -d '{"staffId":"s1","month":"2026-12","days":{"16":{"c":"OFF"}}}' $U/docs/roster/s1_2026-12 >/dev/null
curl -s -H "$A" -X PUT -d '{"date":"2026-12-15","shift":"night","extra":["s1"]}' $U/docs/handovers/2026-12-15-night >/dev/null
ok "ajouté au shift de nuit : N au roster" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"15":{"c":"N","fromShift":"2026-12-15-night"}'
curl -s -H "$A" -X PATCH -d '{"date":"2026-12-16","shift":"day","extra":["s1"]}' $U/docs/handovers/2026-12-16-day >/dev/null
ok "ajouté au shift de jour : D, ancienne case gardée" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"16":{"c":"D","fromShift":"2026-12-16-day","prev":{"c":"OFF"}}'
curl -s -H "$A" -X PATCH -d '{"extra":[]}' $U/docs/handovers/2026-12-16-day >/dev/null; curl -s -H "$A" -X PATCH -d '{"extra":[]}' $U/docs/handovers/2026-12-15-night >/dev/null
R=$(curl -s -H "$A" $U/docs/roster/s1_2026-12); ok "retiré du shift : ancienne case revenue" "$R" '"16":{"c":"OFF"}'; no "retiré du shift : N enlevé" "$R" '"15":'
# jour + nuit le même jour (ajouts ou roster D + ajout de nuit) : C 08:00-08:00 ; retirer un des deux rend l'autre
curl -s -H "$A" -X PUT -d '{"date":"2026-12-20","shift":"day","extra":["s1"]}' $U/docs/handovers/2026-12-20-day >/dev/null
curl -s -H "$A" -X PUT -d '{"date":"2026-12-20","shift":"night","extra":["s1"]}' $U/docs/handovers/2026-12-20-night >/dev/null
ok "jour + nuit : C au roster" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"20":{"c":"C","start":"08:00","end":"08:00","note":"Day + Night","fromShift":"2026-12-20-day+night"'
curl -s -H "$A" -X PATCH -d '{"extra":[]}' $U/docs/handovers/2026-12-20-day >/dev/null
ok "jour retiré : il reste N" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"20":{"c":"N","fromShift":"2026-12-20-night"}'
curl -s -H "$A" -X PATCH -d '{"extra":[]}' $U/docs/handovers/2026-12-20-night >/dev/null
no "nuit retirée : case vide" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"20":'
curl -s -H "$A" -X PATCH -d '{"days":{"16":{"c":"OFF"},"21":{"c":"D"}}}' $U/docs/roster/s1_2026-12 >/dev/null
curl -s -H "$A" -X PUT -d '{"date":"2026-12-21","shift":"night","extra":["s1"]}' $U/docs/handovers/2026-12-21-night >/dev/null
ok "roster D + ajout de nuit : C" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"21":{"c":"C","start":"08:00","end":"08:00","note":"Day + Night","fromShift":"2026-12-21-day+night","prev":{"c":"D"}}'
curl -s -H "$A" -X PATCH -d '{"extra":[]}' $U/docs/handovers/2026-12-21-night >/dev/null
ok "nuit retirée : D revenu" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"21":{"c":"D"}'
# CRS / mécanicien d'un avion de la nuit, au roster en D : C aussi
curl -s -H "$A" -X PUT -d '{"ho":"2026-12-21-night","kind":"visit","reg":"4X-ICA","crs":["s1"],"mech":[]}' $U/docs/shiftItems/vx21 >/dev/null
ok "CRS d'un avion de nuit + roster D : C" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"21":{"c":"C","start":"08:00","end":"08:00","note":"Day + Night","fromShift":"2026-12-21-day+night","prev":{"c":"D"}}'
curl -s -H "$A" -X DELETE $U/docs/shiftItems/vx21 >/dev/null
ok "avion supprimé : D revenu" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"21":{"c":"D"}'
# jour + nuit avec un avion : heures réelles de l'avion (UTC → heure locale), corrigibles à la main ; employé : horaires du contrat
curl -s -H "$A" -X PUT -d '{"date":"2026-12-06","shift":"day","extra":["s1"]}' $U/docs/handovers/2026-12-06-day >/dev/null
curl -s -H "$A" -X PUT -d '{"ho":"2026-12-06-night","kind":"visit","reg":"4X-ICK","arr":"17:05","arrDate":"2026-12-06","dep":"19:05","depDate":"2026-12-06","crs":["s1"],"mech":[]}' $U/docs/shiftItems/vx06 >/dev/null
ok "C : heures de l'avion en heure locale" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"6":{"c":"C","start":"19:05","end":"21:05"'
curl -s -H "$A" -X PATCH -d '{"days":{"6":{"c":"C","start":"18:00","end":"23:00","fromShift":"2026-12-06-day+night","manual":true}}}' $U/docs/roster/s1_2026-12 >/dev/null
curl -s -H "$A" -X PATCH -d '{"notes":"x"}' $U/docs/shiftItems/vx06 >/dev/null
ok "C corrigé à la main : gardé" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"6":{"c":"C","start":"18:00","end":"23:00"'
curl -s -H "$A" -X DELETE $U/docs/shiftItems/vx06 >/dev/null; curl -s -H "$A" -X PATCH -d '{"extra":[]}' $U/docs/handovers/2026-12-06-day >/dev/null
curl -s -H "$A" -X PATCH -d '{"contract":"employee"}' $U/docs/staff/s1 >/dev/null
curl -s -H "$A" -X PUT -d '{"date":"2026-12-07","shift":"day","extra":["s1"]}' $U/docs/handovers/2026-12-07-day >/dev/null
curl -s -H "$A" -X PUT -d '{"date":"2026-12-07","shift":"night","extra":["s1"]}' $U/docs/handovers/2026-12-07-night >/dev/null
ok "employé jour + nuit sans avion : horaires du contrat" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"7":{"c":"C","start":"08:00","end":"08:30"'
curl -s -H "$A" -X PATCH -d '{"extra":[]}' $U/docs/handovers/2026-12-07-day >/dev/null; curl -s -H "$A" -X PATCH -d '{"extra":[]}' $U/docs/handovers/2026-12-07-night >/dev/null
curl -s -H "$A" -X PATCH -d '{"contract":"contractor"}' $U/docs/staff/s1 >/dev/null
# cas existants (avant la règle) recalculés une fois
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_docs (coll,id,data,rev,updated_at,updated_by,deleted) VALUES (?,?,?,?,?,?,0)")->execute(["handovers","2026-12-21-night",json_encode(["date"=>"2026-12-21","shift"=>"night","extra"=>["s1"]]),999999,0,"t"]); $p->prepare("DELETE FROM ways_kv WHERE k=?")->execute(["roster_sync_v"]);' $T/t.db
ok "shift existant recalculé une fois : C" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"21":{"c":"C"'
# découpage 3 × 8 : soirée → E ; soirée + nuit → C « Evening + Night » ; shift remis gardé
curl -s -H "$A" -X PATCH -d '{"shiftPlan":{"preset":"3x8"}}' $U/docs/settings/company >/dev/null
curl -s -H "$A" -X PUT -d '{"date":"2026-12-22","shift":"evening","extra":["s1"]}' $U/docs/handovers/2026-12-22-evening >/dev/null
ok "3x8 : soirée → E" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"22":{"c":"E","fromShift":"2026-12-22-evening"}'
curl -s -H "$A" -X PUT -d '{"date":"2026-12-22","shift":"night","extra":["s1"]}' $U/docs/handovers/2026-12-22-night >/dev/null
ok "3x8 : soirée + nuit → C" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"22":{"c":"C","start":"16:00","end":"08:00","note":"Evening + Night","fromShift":"2026-12-22-evening+night"'
curl -s -H "$A" -X PATCH -d '{"extra":[]}' $U/docs/handovers/2026-12-22-evening >/dev/null; curl -s -H "$A" -X PATCH -d '{"extra":[]}' $U/docs/handovers/2026-12-22-night >/dev/null
no "3x8 : retiré, case vide" "$(curl -s -H "$A" $U/docs/roster/s1_2026-12)" '"22":'
# changer le découpage avec des shifts remis : le serveur fige leur horaire (3 × 8 ici), le verrou reste entier
echo "> découpage changé : shifts remis"
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_docs (coll,id,data,rev,updated_at,updated_by,deleted) VALUES (?,?,?,?,?,?,0)")->execute(["handovers","2026-12-23-evening",json_encode(["date"=>"2026-12-23","shift"=>"evening","out"=>["by"=>"Marc","at"=>"2026-12-23T22:30:00Z"]]),999999,0,"t"]);' $T/t.db
curl -s -H "$A" -X PUT -d '{"date":"2026-12-23","shift":"day","out":{"by":"Marc","at":"2026-12-23T14:30:00Z"}}' $U/docs/handovers/2026-12-23-day >/dev/null
ok "remise : horaire figé par le serveur" "$(curl -s -H "$A" $U/docs/handovers/2026-12-23-day)" '"shDef":{"k":"day","name":"Day","code":"D","start":"08:00","end":"16:30","a":480,"b":990}'
ok "horaire d'un shift remis : verrouillé, même pour un administrateur" "$(curl -s -H "$A" -X PATCH -d '{"shDef":{"a":0,"b":60}}' $U/docs/handovers/2026-12-23-evening)" 'verrouillé'
ok "découpage changé malgré des shifts remis" "$(curl -s -H "$A" -X PATCH -d '{"shiftPlan":{"preset":"2x12"}}' $U/docs/settings/company)" '"ok":true'
ok "shift remis avant : garde son horaire 3x8" "$(curl -s -H "$A" $U/docs/handovers/2026-12-23-evening)" '"shDef":{"k":"evening","name":"Evening","code":"E","start":"16:00","end":"00:30","a":960,"b":1470}'
curl -s -H "$A" -X PUT -d '{"ho":"2026-12-24-day","kind":"visit","reg":"9H-MOV"}' $U/docs/shiftItems/vmov >/dev/null
ok "ligne déplacée vers un shift remis : refusée" "$(curl -s -H "$A" -X PATCH -d '{"ho":"2026-12-23-day"}' $U/docs/shiftItems/vmov)" 'verrouillé'
curl -s -H "$A" -X DELETE $U/docs/shiftItems/vmov >/dev/null
echo "> liens"
ok "lien entre fiches" "$(curl -s -H "$B" -X PUT -d '{"a":{"coll":"vehicles","id":"v1"},"b":{"coll":"clients","id":"c-001"}}' $U/docs/links/lk-1)" '"ok":true'
echo "> organismes (multi-clients) : isolation"
OB="Host: beta.test"
ok "registre : réservé à la clé de la plateforme" "$(curl -s -H "$A" $U/platform/orgs)" 'Platform access only'
ok "organisme principal par défaut" "$(curl -s $U/health)" '"org":"challenge"'
ok "adresse inconnue → organisme principal" "$(curl -s -H 'Host: other.test' $U/health)" '"org":"challenge"'
ok "création d'un organisme" "$(curl -s -H "$K" -X POST -d '{"slug":"beta","code":"bta","name":"Beta Aero","hosts":["beta.test","Beta.Test"]}' $U/platform/orgs)" '"prefix":"o_beta_"'
ok "slug déjà pris" "$(curl -s -H "$K" -X POST -d '{"slug":"beta","name":"X"}' $U/platform/orgs)" 'already used'
ok "slug principal réservé" "$(curl -s -H "$K" -X POST -d '{"slug":"challenge","name":"X"}' $U/platform/orgs)" 'already used'
ok "code CHT réservé à Challenge Technic" "$(curl -s -H "$K" -X POST -d '{"slug":"gamma","code":"cht","name":"X"}' $U/platform/orgs)" 'Code already used by challenge'
ok "slug invalide" "$(curl -s -H "$K" -X POST -d '{"slug":"o_x","name":"X"}' $U/platform/orgs)" 'Slug'
ok "adresse déjà prise" "$(curl -s -H "$K" -X POST -d '{"slug":"gamma","name":"G","hosts":["beta.test"]}' $U/platform/orgs)" 'Host already used'
ok "code à 3 lettres déjà pris" "$(curl -s -H "$K" -X POST -d '{"slug":"gamma","code":"BTA","name":"G"}' $U/platform/orgs)" 'Code already used'
ok "code invalide" "$(curl -s -H "$K" -X POST -d '{"slug":"gamma","code":"AB","name":"G"}' $U/platform/orgs)" 'Code:'
ok "organisme principal inscrit au registre" "$(curl -s -H "$K" $U/platform/orgs)" '"slug":"challenge","code":"CHT","name":"Challenge Technic","prefix":"ways_"'
ok "organisme principal modifiable" "$(curl -s -H "$K" -X PATCH -d '{"name":"Challenge Technic Ltd"}' $U/platform/orgs/challenge)" '"ok":true'
ok "adresse invalide" "$(curl -s -H "$K" -X POST -d '{"slug":"gamma","name":"G","hosts":["a b"]}' $U/platform/orgs)" 'Invalid host'
ok "liste des organismes" "$(curl -s -H "$K" $U/platform/orgs)" '"slug":"beta","code":"BTA","name":"Beta Aero","prefix":"o_beta_","hosts":\["beta.test"\]'
ok "requête vers l'organisme beta" "$(curl -s -H "$OB" $U/health)" '"org":"beta"'
ok "beta part de zéro" "$(curl -s -H "$OB" -H "$K" $U/docs/clients)" '"rev":0,"docs":\[\]'
curl -s -H "$OB" -H "$K" -X PUT -d '{"name":"Beta Only Client"}' $U/docs/clients/c-b1 >/dev/null
ok "beta voit sa fiche" "$(curl -s -H "$OB" -H "$K" $U/docs/clients)" 'Beta Only Client'
no "beta ne voit pas les fiches du principal" "$(curl -s -H "$OB" -H "$K" $U/docs/clients)" 'Liège'
no "le principal ne voit pas les fiches de beta" "$(curl -s -H "$A" $U/docs/clients)" 'Beta Only'
no "export du principal sans beta" "$(curl -s -H "$K" $U/export)" 'Beta Only'
no "changements du principal sans beta" "$(curl -s -H "$A" "$U/changes?since=0")" 'Beta Only'
no "changements de beta sans le principal" "$(curl -s -H "$OB" -H "$K" "$U/changes?since=0")" 'Liège'
ok "session du principal refusée chez beta" "$(curl -s -H "$OB" -H "$A" $U/auth/me)" 'Non autorisé'
ok "session du principal refusée sur les fiches de beta" "$(curl -s -H "$OB" -H "$A" $U/docs/clients)" 'Non autorisé'
ok "connexion beta non configurée (utilisateurs à part)" "$(curl -s -H "$OB" $U/auth/status)" '"configured":false'
echo 'beta file' > $T/beta.txt
R=$(curl -s -H "$OB" -H "$K" -F "file=@$T/beta.txt" $U/files); BF=$(echo $R | php -r 'echo json_decode(stream_get_contents(STDIN))->id ?? "";')
ok "fichier envoyé chez beta" "$R" '"ok":true'
ok "fichier rangé dans le dossier de beta" "$(ls $T/up-beta/)" "$BF"
no "fichier absent du dossier du principal" "$(ls $T/up/)" "$BF"
ok "fichier de beta introuvable depuis le principal" "$(curl -s -H "$K" $U/files/$BF)" 'introuvable'
ok "fichier lisible chez beta" "$(curl -s -H "$OB" -H "$K" $U/files/$BF)" 'beta file'
ok "tables séparées dans la base" "$(php -r '$p=new PDO("sqlite:".$argv[1]); echo $p->query("SELECT COUNT(*) FROM o_beta_docs WHERE id=\"c-b1\"")->fetchColumn(), "/", $p->query("SELECT COUNT(*) FROM ways_docs WHERE id=\"c-b1\"")->fetchColumn();' $T/t.db)" '^1/0$'
ok "suspension d'un organisme" "$(curl -s -H "$K" -X PATCH -d '{"status":"suspended"}' $U/platform/orgs/beta)" '"ok":true'
ok "organisme suspendu inaccessible" "$(curl -s -H "$OB" $U/health)" 'suspended'
ok "réactivation" "$(curl -s -H "$K" -X PATCH -d '{"status":"active"}' $U/platform/orgs/beta)" '"ok":true'
ok "beta de nouveau joignable" "$(curl -s -H "$OB" $U/health)" '"org":"beta"'
echo "> portail commun (code à 3 lettres), éteint par défaut"
ok "portail éteint par défaut" "$(curl -s -X POST -d '{"code":"CHT"}' $U/portal/lookup)" 'Portal not enabled'
ok "réglages du portail : clé de la plateforme seulement" "$(curl -s -H "$A" $U/platform/settings)" 'Platform access only'
ok "réglages du portail par défaut" "$(curl -s -H "$K" $U/platform/settings)" '"portalEnabled":false'
ok "sous-domaine ignoré tant que le portail est éteint" "$(curl -s -H 'Host: beta.orgs.test' $U/health)" '"org":"challenge"'
ok "nom de l'organisme sur la page de connexion" "$(curl -s -H "$OB" $U/auth/status)" '"code":"BTA","name":"Beta Aero"'
ok "domaine invalide refusé" "$(curl -s -H "$K" -X PATCH -d '{"orgDomain":"bad domain"}' $U/platform/settings)" 'Invalid host'
ok "allumage du portail" "$(curl -s -H "$K" -X PATCH -d '{"portalEnabled":true,"portalHost":"portal.test","orgDomain":"Orgs.Test"}' $U/platform/settings)" '"portalEnabled":true,"portalHost":"portal.test","orgDomain":"orgs.test"'
ok "code → adresse de l'organisme" "$(curl -s -X POST -d '{"code":"cht"}' $U/portal/lookup)" '"name":"Challenge Technic Ltd","url":"https://challenge.orgs.test/"'
ok "code de beta" "$(curl -s -X POST -d '{"code":"BTA"}' $U/portal/lookup)" '"url":"https://beta.orgs.test/"'
ok "code inconnu" "$(curl -s -X POST -d '{"code":"ZZZ"}' $U/portal/lookup)" 'Unknown organisation code'
ok "code mal formé" "$(curl -s -X POST -d '{"code":"ZZ"}' $U/portal/lookup)" '3-letter'
ok "sous-domaine → beta" "$(curl -s -H 'Host: beta.orgs.test' $U/health)" '"org":"beta"'
ok "sous-domaine → Challenge Technic" "$(curl -s -H 'Host: challenge.orgs.test' $U/health)" '"org":"challenge"'
ok "sous-domaine inconnu refusé" "$(curl -s -H 'Host: nobody.orgs.test' $U/health)" 'Unknown organisation'
no "beta par sous-domaine ne voit pas Challenge" "$(curl -s -H 'Host: beta.orgs.test' -H "$K" $U/docs/clients)" 'Liège'
curl -s -H "$K" -X PATCH -d '{"status":"suspended"}' $U/platform/orgs/beta >/dev/null
ok "organisme suspendu absent du portail" "$(curl -s -X POST -d '{"code":"BTA"}' $U/portal/lookup)" 'Unknown organisation code'
curl -s -H "$K" -X PATCH -d '{"status":"active"}' $U/platform/orgs/beta >/dev/null
ok "extinction du portail" "$(curl -s -H "$K" -X PATCH -d '{"portalEnabled":false}' $U/platform/settings)" '"portalEnabled":false'
ok "portail éteint : sous-domaine ignoré" "$(curl -s -H 'Host: beta.orgs.test' $U/health)" '"org":"challenge"'
echo "> équipe de la plateforme (console my-145-station.pro)"
OP="Host: pro.test"
ok "création de l'équipe plateforme avec premier admin" "$(curl -s -H "$K" -X POST -d '{"slug":"ways","name":"WAYS team","kind":"platform","code":"WAY","hosts":["pro.test"],"adminName":"Wanda Ways","adminEmail":"wanda@example.test"}' $U/platform/orgs)" '"kind":"platform"},"url":"https://pro.test/","admin":true,"mail":true'
ok "une seule équipe plateforme" "$(curl -s -H "$K" -X POST -d '{"slug":"ways2","name":"X","kind":"platform"}' $U/platform/orgs)" 'Platform team already exists'
ok "équipe plateforme : pas de code portail" "$(curl -s -H "$K" $U/platform/orgs)" '"slug":"ways","code":null'
ok "premier admin mal saisi" "$(curl -s -H "$K" -X POST -d '{"slug":"delta","name":"D","adminName":"X","adminEmail":"bad"}' $U/platform/orgs)" 'First administrator'
ok "boîte d'envoi reprise, connexion prête" "$(curl -s -H "$OP" $U/auth/status)" '"configured":true'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO o_ways_kv VALUES (?,?)")->execute(["master_hash",password_hash("87654321",PASSWORD_DEFAULT)]);' $T/t.db
R=$(curl -s -H "$OP" -X POST -d '{"name":"Wanda Ways","code":"87654321"}' $U/auth/verify); WS=$(echo "$R" | jget secret); WT=$(echo "$R" | jget ticket)
ok "admin plateforme : 2FA à activer" "$R" '"tfa":"enroll"'
WTOK=$(curl -s -H "$OP" -X POST -d "{\"ticket\":\"$WT\",\"code\":\"$(php $D/totp.php $WS)\"}" $U/auth/2fa | jget token); W="Authorization: Bearer $WTOK"
ok "équipe plateforme : accès à la console" "$(curl -s -H "$OP" -H "$W" $U/auth/me)" '"platform":true'
ok "console : liste des organismes" "$(curl -s -H "$OP" -H "$W" $U/platform/orgs)" '"slug":"beta"'
ok "admin client : pas de console" "$(curl -s -H "$A" $U/auth/me)" '"platform":false'
ok "session plateforme refusée chez un client" "$(curl -s -H "$OB" -H "$W" $U/platform/orgs)" 'Non autorisé'
ok "console : création d'un client avec premier admin" "$(curl -s -H "$OP" -H "$W" -X POST -d '{"slug":"delta","code":"DLT","name":"Delta Tech","hosts":["delta.test"],"adminName":"Dan Delta","adminEmail":"dan@example.test"}' $U/platform/orgs)" '"admin":true'
ok "le client voit son premier admin" "$(php -r '$p=new PDO("sqlite:".$argv[1]); echo $p->query("SELECT name || \"/\" || role FROM o_delta_users")->fetchColumn();' $T/t.db)" '^Dan Delta/admin$'
no "le premier admin n'est pas chez Challenge" "$(php -r '$p=new PDO("sqlite:".$argv[1]); echo $p->query("SELECT GROUP_CONCAT(name) FROM ways_users")->fetchColumn();' $T/t.db)" 'Dan Delta'
ok "console : pas de suspension de sa propre équipe" "$(curl -s -H "$OP" -H "$W" -X PATCH -d '{"status":"suspended"}' $U/platform/orgs/ways)" 'cannot suspend'
ok "console : réglages du portail" "$(curl -s -H "$OP" -H "$W" $U/platform/settings)" '"portalEnabled":false'
# --- plusieurs stations dans l'organisme (api/station.php) ---
echo "> plusieurs stations"
L="X-Station: LGG"; G="X-Station: CGN"; say() { curl -s "${@:2}" -X POST -d "$(php -r 'echo json_encode(["text"=>$argv[1]]);' "$1")" $U/assistant/say; }
ok "une seule station au départ" "$(curl -s -H "$A" $U/auth/me)" '"station":"TLV","mainStation":{"code":"TLV"[^}]*},"stations":\[{"code":"TLV"[^]{]*}\]'
ok "station : refusée au bureau" "$(curl -s -H "$B" -X PUT -d '{"name":"Liège"}' $U/docs/stations/LGG)" 'Only Headquarters'
ok "station : code IATA exigé" "$(curl -s -H "$A" -X PUT -d '{"name":"Liège"}' $U/docs/stations/Liege)" '3 or 4 letters'
ok "station : nom exigé" "$(curl -s -H "$A" -X PUT -d '{"name":" "}' $U/docs/stations/LGG)" 'a name'
ok "station : fuseau vérifié" "$(curl -s -H "$A" -X PUT -d '{"name":"Liège","timeZone":"Europe/Liege"}' $U/docs/stations/LGG)" 'Unknown time zone'
ok "station : la principale n'a pas de fiche" "$(curl -s -H "$A" -X PUT -d '{"name":"Tel Aviv"}' $U/docs/stations/TLV)" 'main station'
ok "station LGG créée" "$(curl -s -H "$A" -X PUT -d '{"name":"Liège","icao":"ebLG","timeZone":"Europe/Brussels"}' $U/docs/stations/LGG)" '"ok":true'
ok "station CGN créée" "$(curl -s -H "$A" -X PUT -d '{"name":"Cologne","timeZone":"Europe/Berlin"}' $U/docs/stations/CGN)" '"ok":true'
ok "code de la station principale verrouillé" "$(curl -s -H "$A" -X PATCH -d '{"stationCode":"BRU"}' $U/docs/settings/company)" 'can no longer be changed'
# chacun sa station : Marc à Liège seulement, Bea mobile (Tel Aviv et Liège)
curl -s -H "$A" -X PUT -d '{"name":"Bea Bureau","email":"bea@example.test","function":"engineer","stations":["TLV","lgg","LGG"]}' $U/docs/staff/sbea >/dev/null
ok "stations cochées, sans doublon" "$(curl -s -H "$A" $U/docs/staff/sbea)" '"stations":\["TLV","LGG"\]'
ok "station inconnue refusée dans une fiche" "$(curl -s -H "$A" -X PATCH -d '{"stations":["XXX"]}' $U/docs/staff/s1)" 'Unknown or closed station'
ok "bureau mobile : ne coche pas de station" "$(curl -s -H "$B" -X PATCH -d '{"stations":["CGN"]}' $U/docs/staff/sbea)" 'managed by Headquarters'
curl -s -H "$A" -X PATCH -d '{"function":"mechanic","sysAdmin":false,"stations":["LGG"]}' $U/docs/staff/s1 >/dev/null
R=$(curl -s -H "$HT" $U/auth/me); ok "une seule station : connecté directement à Liège" "$R" '"station":"LGG"'; no "une seule station : pas d'autre choix" "$R" '"code":"CGN"\|"code":"TLV","name":"[^"]*","main"'
ok "mobile : Tel Aviv et Liège au choix" "$(curl -s -H "$B" $U/auth/me)" '"stations":\[{"code":"TLV"[^}]*},{"code":"LGG"[^}]*}\]'
ok "administrateur : toutes les stations" "$(curl -s -H "$A" $U/auth/me)" '"code":"CGN"'
R=$(curl -s -H "$HT" -H "X-Station: TLV" $U/docs/handovers); ok "station refusée à qui n'y est pas" "$R" 'do not have access to station TLV'; ok "station refusée : signalé au navigateur" "$R" '"station":false'
ok "mobile : pas d'accès à une station non cochée" "$(curl -s -H "$B" -H "$G" $U/docs/tools)" 'do not have access'
# données séparées
curl -s -H "$B" -X PUT -d '{"plate":"TLV-VAN"}' $U/docs/vehicles/vst >/dev/null
ok "même identifiant dans deux stations" "$(curl -s -H "$B" -H "$L" -X PUT -d '{"plate":"LGG-VAN"}' $U/docs/vehicles/vst)" '"ok":true'
ok "véhicule de Tel Aviv intact" "$(curl -s -H "$B" $U/docs/vehicles/vst)" 'TLV-VAN'; ok "véhicule de Liège" "$(curl -s -H "$HT" $U/docs/vehicles/vst)" 'LGG-VAN'
R=$(curl -s -H "$HT" $U/docs/vehicles); no "liste : rien de Tel Aviv à Liège" "$R" 'TLV-VAN\|1-TER-001'
ok "clients communs aux stations" "$(curl -s -H "$B" -H "$L" $U/docs/clients)" 'Grâce-Hollogne'
ok "personnel commun aux stations" "$(curl -s -H "$HT" $U/docs/staff)" 'Autre Personne'
R=$(curl -s -H "$B" -H "$L" "$U/changes?since=0&colls=vehicles,staff,settings"); ok "mises à jour : noms simples" "$R" '"coll":"vehicles","id":"vst"'; no "mises à jour : rien d'une autre station" "$R" 'TLV-VAN\|vehicles@'
ok "suppression limitée à sa station" "$(curl -s -H "$B" -H "$L" -X DELETE $U/docs/vehicles/vst; curl -s -H "$B" $U/docs/vehicles/vst)" 'TLV-VAN'
# réglages : communs ou de la station
R=$(curl -s -H "$A" -H "$L" $U/docs/settings/company); ok "réglages de Liège : code et fuseau" "$R" '"stationCode":"LGG".*"timeZone":"Europe/Brussels"'; ok "réglages communs partagés" "$R" 'Station Test'
curl -s -H "$A" -H "$L" -X PATCH -d '{"gustKt":33,"stationName":"Liège Airport","phone":"+32 4 000"}' $U/docs/settings/company >/dev/null
R=$(curl -s -H "$A" $U/docs/settings/company); no "réglage de Liège absent de Tel Aviv" "$R" '"gustKt":33\|Liège Airport'; ok "réglage commun modifié depuis Liège" "$R" '+32 4 000'; ok "code principal intact" "$R" '"stationCode":"TLV"'
ok "nom de la station mis à jour" "$(curl -s -H "$A" $U/docs/stations/LGG)" 'Liège Airport'
# personnel mobile : jours déjà pris ailleurs
curl -s -H "$B" -X PUT -d '{"staffId":"sbea","month":"2027-03","days":{"4":{"c":"D"},"5":{"c":"OFF"}}}' $U/docs/roster/sbea_2027-03 >/dev/null
R=$(curl -s -H "$B" -H "$L" "$U/stations/roster?month=2027-03"); ok "mobile : jour déjà planifié à Tel Aviv" "$R" '"sbea":{"4":\[{"st":"TLV","c":"D"}\]}'
# numéros et Notion
no "Notion : rien d'écrit pour une station sans page choisie" "$(curl -s -H "$A" -H "$L" $U/notion/status)" '"parent":"[^"]'
# notes d'équipe par station
curl -s -H "$B" -H "$L" -X PUT -d '{"title":"Note Liège","body":"x","team":true}' $U/docs/notes/nlgg >/dev/null
no "note d'équipe de Liège absente de Tel Aviv" "$(curl -s -H "$A" $U/docs/notes)" 'Note Liège'; ok "note d'équipe visible à Liège" "$(curl -s -H "$HT" $U/docs/notes)" 'Note Liège'
# sauvegarde : tout, avec la station
R=$(curl -s -H "$A" -H "$L" -X PUT -d '{"title":"Pushback LGG"}' $U/docs/situations/sst; curl -s -H "$A" $U/export); ok "sauvegarde : données de chaque station" "$R" '"situations@LGG"'
ok "restauration d'une autre station" "$(curl -s -H "$A" -X POST -d '{"tires@LGG":[{"id":"tst","ref":"T1"}]}' $U/import; curl -s -H "$HT" $U/docs/tires)" '"tst"'
(php -S 127.0.0.1:8770 "$D/anthropic-mock.php" >/dev/null 2>&1 &); sleep 0.5
curl -s -H "$A" -X POST -d '{"cap":500}' $U/assistant/config >/dev/null   # le plafond a été atteint exprès plus haut
# Huginn : change de station, dans la limite des droits de la personne
R=$(say 'Station LGG : {"tool":"create_record","in":{"collection":"needs","data":{"title":"Torque wrench","status":"asked"}}}' -H "$B"); ok "Huginn travaille dans une autre station" "$R" '"st":"LGG"'
ok "Huginn : besoin créé à Liège" "$(curl -s -H "$B" -H "$L" $U/docs/needs)" 'Torque wrench'; no "Huginn : rien à Tel Aviv" "$(curl -s -H "$B" $U/docs/needs)" 'Torque wrench'
ok "Huginn : station non cochée refusée" "$(say 'Station CGN : {"tool":"search_records","in":{"collection":"needs"}}' -H "$B")" "pas accès à la station CGN"
ok "Huginn : fiche staff refusée au bureau" "$(say 'Outil {"tool":"update_record","in":{"collection":"staff","id":"s2","changes":{"phone":"999"}}}' -H "$B")" 'managed by Headquarters'
say 'Outil {"tool":"update_record","in":{"collection":"staff","id":"s2","changes":{"stations":["CGN","LGG"]}}}' -H "$A" >/dev/null; ok "Huginn : un administrateur affecte une personne" "$(curl -s -H "$A" $U/docs/staff/s2)" '"stations":\["CGN","LGG"\]'
say 'Outil {"tool":"create_record","in":{"collection":"stations","data":{"code":"BRU","name":"Brussels","timeZone":"Europe/Brussels"}}}' -H "$A" >/dev/null; ok "Huginn : un administrateur crée une station" "$(curl -s -H "$A" $U/docs/stations/BRU)" 'Brussels'
# WhatsApp : la station choisie reste ouverte pour les messages suivants
wa "$(wamsg 32475123456 wamid.ST1 'Station LGG : {\"tool\":\"search_records\",\"in\":{\"collection\":\"needs\"}}')" >/dev/null; sleep 2
wa "$(wamsg 32475123456 wamid.ST2 'Outil {\"tool\":\"create_record\",\"in\":{\"collection\":\"needs\",\"data\":{\"title\":\"WA need\",\"status\":\"asked\"}}}')" >/dev/null; sleep 2
ok "WhatsApp : message suivant dans la station choisie" "$(curl -s -H "$B" -H "$L" $U/docs/needs)" 'WA need'; no "WhatsApp : rien à Tel Aviv" "$(curl -s -H "$B" $U/docs/needs)" 'WA need'
pkill -f "127.0.0.1:8770" || true
# fermeture et suppression
ok "fermeture refusée : quelqu'un n'a que cette station" "$(curl -s -H "$A" -X PATCH -d '{"active":false}' $U/docs/stations/LGG)" 'only has station LGG'
ok "suppression refusée : du personnel y est affecté" "$(curl -s -H "$A" -X DELETE $U/docs/stations/CGN)" 'assigned to CGN'
ok "station vide supprimée" "$(curl -s -H "$A" -X DELETE $U/docs/stations/BRU)" '"ok":true'
curl -s -H "$A" -X PATCH -d '{"stations":[]}' $U/docs/staff/s1 >/dev/null; ok "rien de coché = station principale" "$(curl -s -H "$HT" $U/auth/me)" '"station":"TLV"'
# garde-fou : toute requête SQL passe par db() (TenantPDO) → aucune connexion PDO ouverte ailleurs
no "aucune connexion SQL hors db()" "$(grep -ln 'new PDO(' $D/../api/*.php | grep -v install.php)" 'php'
echo "> sécurité de la connexion"
ok "état du second facteur" "$(curl -s -H "$A" $U/auth/tfa)" '"on":true'
ok "terrain : second facteur facultatif" "$(curl -s -H "$HT" $U/auth/tfa)" '"required":false'
R=$(curl -s -X POST -d '{"name":"Elise Dupont","code":"12345678"}' $U/auth/verify); ok "code maître : second facteur demandé" "$R" '"tfa":"verify"'; no "code maître : pas de session directe" "$R" '"token"'
TK=$(echo "$R" | jget ticket)
R=$(curl -s -X POST -d "{\"ticket\":\"$TK\",\"code\":\"$REC\"}" $U/auth/2fa); ok "connexion avec un code de secours" "$R" '"token"'
R=$(curl -s -X POST -d '{"name":"Elise Dupont","code":"12345678"}' $U/auth/verify); TK=$(echo "$R" | jget ticket)
ok "code de secours à usage unique" "$(curl -s -X POST -d "{\"ticket\":\"$TK\",\"code\":\"$REC\"}" $U/auth/2fa)" 'incorrect'
ok "réinitialisation du second facteur (admin)" "$(curl -s -H "$A" -X POST $U/auth/users/u3/tfa-reset)" '"ok":true'
ok "sessions fermées à la réinitialisation" "$(curl -s -H "$B" $U/auth/me)" 'Non autorisé'
R=$(curl -s -X POST -d '{"name":"Bea Bureau","code":"12345678"}' $U/auth/verify); ok "réactivation demandée" "$R" '"tfa":"enroll"'
ok "second facteur à réactiver" "$(curl -s -H "$A" $U/auth/users)" '"name":"Bea Bureau","email":"bea@example.test","role":"bureau","active":true,"tfa":false'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["master_fail","[]"]); $p->prepare("DELETE FROM ways_kv WHERE k LIKE ?")->execute(["ipfail:%"]);' $T/t.db
for i in 1 2 3 4 5; do curl -s -X POST -d '{"name":"Elise Dupont","code":"99999999"}' $U/auth/verify >/dev/null; done
ok "code maître bloqué après 5 échecs" "$(curl -s -X POST -d '{"name":"Elise Dupont","code":"12345678"}' $U/auth/verify)" 'incorrect'
ok "alerte de blocage enregistrée" "$(php -r '$p=new PDO("sqlite:".$argv[1]); echo $p->query("SELECT v FROM ways_kv WHERE k=\"master_lock\"")->fetch()[0];' $T/t.db)" '[0-9]'
for i in 1 2 3 4; do curl -s -X POST -d '{"name":"Elise Dupont","code":"99999999"}' $U/auth/verify >/dev/null; done
ok "limite par adresse IP" "$(curl -s -X POST -d '{"name":"Elise Dupont","code":"99999999"}' $U/auth/verify)" 'Trop d'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["tfa_epoch",(string)(round(microtime(true)*1000)+60000)]);' $T/t.db
ok "anciennes sessions admin fermées" "$(curl -s -H "$A" $U/auth/me)" 'Non autorisé'
ok "session terrain conservée" "$(curl -s -H "$HT" $U/auth/me)" '"role":"terrain"'
php -r '$p=new PDO("sqlite:".$argv[1]); $p->prepare("REPLACE INTO ways_kv VALUES (?,?)")->execute(["tfa_epoch","1"]);' $T/t.db
c -H "Authorization: Bearer $S" -X PUT -d '{"role":"bureau"}' $U/auth/users/u1
c -H "Authorization: Bearer $S" -X POST $U/auth/logout
c -H "Authorization: Bearer $S" $U/auth/me
c -H "$K" $U/export
