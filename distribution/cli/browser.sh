ensure_browser_identity() {
  mkdir -p "$DATACUBE_HOME/secrets"
  chmod 0700 "$DATACUBE_HOME/secrets"
  ensure_api_image || fail 'identity image unavailable'
  if [ -f "$DATACUBE_HOME/secrets/dex_config" ] && grep -q '"staticPasswords"' "$DATACUBE_HOME/secrets/dex_config" && [ "${DATACUBE_IDENTITY_RESTORE:-0}" != 1 ]; then
    checkpoint="$DATACUBE_HOME/identity-before-browser"
    mkdir -p "$checkpoint"; chmod 0700 "$checkpoint"
    if [ ! -f "$checkpoint/complete.json" ] && docker volume inspect "${DATACUBE_PROJECT}_idp_data" >/dev/null 2>&1; then
      containers=$(docker ps -q --filter "label=com.docker.compose.project=$DATACUBE_PROJECT" --filter 'label=com.docker.compose.service=idp')
      for container in $containers; do docker stop "$container" >/dev/null || fail 'could not stop identity'; done
      if ! docker run --rm --user "$(id -u):$(id -g)" --network none --read-only --cap-drop ALL --memory 128m --memory-swap 128m --pids-limit 32 -v "${DATACUBE_PROJECT}_idp_data:/state:ro" -v "$DATACUBE_HOME/secrets:/run/secrets:ro" -v "$checkpoint:/checkpoint" datacube-api:local node /app/installation/src/idp-checkpoint.ts; then
        for container in $containers; do docker start "$container" >/dev/null; done
        fail 'identity checkpoint failed; configuration preserved'
      fi
    fi
  fi
  docker run --rm --user "$(id -u):$(id -g)" --network none --read-only --cap-drop ALL --memory 128m --memory-swap 128m --pids-limit 32 -e DATACUBE_PUBLIC_URL -v "$DATACUBE_HOME:/installation" datacube-api:local node /app/installation/src/idp-file-prepare.ts "$DATACUBE_PORT" || fail 'identity preparation failed'
}

open_browser_setup() {
  # Soon after you go up, the API and login may take a while to respond (much more with images emulated in the Apple chip):
  # Try for up to a few 5 minutes before you give up.
  sign_in_try=0
  until required=$(dc exec -T api node -e 'const q=require("http").get({host:"gateway",port:8080,path:"/auth/state",headers:{host:process.argv[1]},timeout:30000},r=>{let b="";r.setEncoding("utf8");r.on("data",c=>b+=c);r.on("end",()=>{try{if(r.statusCode!==200)throw 0;const s=JSON.parse(b);if(typeof s.setupRequired!=="boolean")throw 0;process.stdout.write(String(s.setupRequired))}catch{process.exit(1)}})});q.on("timeout",()=>q.destroy());q.on("error",()=>process.exit(1))' "$DATACUBE_PUBLIC_HOST"); do
    sign_in_try=$((sign_in_try + 1))
    [ "$sign_in_try" -lt 30 ] || fail 'Datacube did not become ready for sign-in.'
    sleep 10
  done
  url="$DATACUBE_PUBLIC_URL/"
  if [ "$required" = true ]; then
    docker run --rm --user "$(id -u):$(id -g)" --network none --read-only --cap-drop ALL --memory 128m --memory-swap 128m --pids-limit 32 -v "$DATACUBE_HOME:/installation" datacube-api:local node /app/installation/src/idp-file-prepare.ts "$DATACUBE_PORT" ticket || fail 'setup binding failed'
    ticket=$(sed -n 's/.*"token":"\([A-Za-z0-9_-]*\)".*/\1/p' "$DATACUBE_HOME/secrets/browser_setup_ticket")
    url="$DATACUBE_PUBLIC_URL/auth/setup#setup=$ticket"
  elif [ "$required" != false ]; then fail 'Invalid installation state.'; fi
  # CLI's first guided execution (DATACUBE_NO_BROWSER=1): CLI reads the link to the secret file (only this user), opens
  # the browser and shows the address. The link never leaves the script screen or the records.
  if [ "${DATACUBE_NO_BROWSER:-0}" = 1 ]; then
    if [ "$required" = true ]; then progress setup-ticket; else progress setup-ready; fi
    unset ticket url required
    return 0
  fi
  if command -v xdg-open >/dev/null 2>&1; then xdg-open "$url" >/dev/null 2>&1
  elif command -v open >/dev/null 2>&1; then open "$url"
  else fail 'No browser launcher available on this computer.'; fi
  unset ticket url required
}
