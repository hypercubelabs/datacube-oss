# Light and disposable test: only three containers up to 64 MiB; no installation, volume or fixed door.
# Requires built image:--pull builder=false --network=none -f platform/egress.Dockerfile -t datacube-egress:dat56-prova platform
param([string]$Image = 'datacube-egress:dat56-prova')
$ErrorActionPreference = 'Stop'
$suffix = [guid]::NewGuid().ToString('N').Substring(0, 10)
$prefix = "dat56-egress-smoke-$suffix"
$repository = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$runtime = ((Get-Content -Raw (Join-Path $repository 'distribution/lock/images.lock.json') | ConvertFrom-Json).images | Where-Object name -eq 'node').ref
$modelNet = "$prefix-model"; $frontNet = "$prefix-front"; $outNet = "$prefix-out"
$egress = "$prefix-egress"; $gateway = "$prefix-gateway"
function Invoke-CheckedDocker {
    $result = & docker @args
    if ($LASTEXITCODE -ne 0) { throw "smoke_docker_failed ($($args[0]))" }
    return $result
}
try {
    Invoke-CheckedDocker network create --internal $modelNet | Out-Null
    Invoke-CheckedDocker network create --internal $frontNet | Out-Null
    Invoke-CheckedDocker network create $outNet | Out-Null
    # Previous miniature installation: the gateway has a random port. No real installation port is used.
    $gatewayCommand = 'require("node:http").createServer((q,s)=>s.end("dat56-ingress-ok")).listen(8080,"0.0.0.0")'
    Invoke-CheckedDocker run -d --pull=never --name $gateway --network $outNet --user 1000:1000 --memory 64m --memory-swap 64m --cpus 0.25 --read-only --cap-drop ALL --security-opt no-new-privileges -p '127.0.0.1::8080' $runtime node -e $gatewayCommand | Out-Null
    $oldPublished = (Invoke-CheckedDocker port $gateway 8080/tcp).Trim()
    $oldPort = $oldPublished.Split(':')[-1]
    # It is equivalent to the unpublished Gateway recreation by CLI before climbing the egress.
    Invoke-CheckedDocker rm -f $gateway | Out-Null
    Invoke-CheckedDocker run -d --pull=never --name $gateway --network $frontNet --network-alias gateway --user 1000:1000 --memory 64m --memory-swap 64m --cpus 0.25 --read-only --cap-drop ALL --security-opt no-new-privileges $runtime node -e $gatewayCommand | Out-Null
    Invoke-CheckedDocker create --pull=never --name $egress --network $outNet --user 1000:1000 --memory 64m --memory-swap 64m --cpus 0.25 --pids-limit 32 --read-only --cap-drop ALL --security-opt no-new-privileges -e NODE_OPTIONS=--max-old-space-size=32 -e DATACUBE_MODEL_CLOUD_HOSTS=example.com -p "127.0.0.1:${oldPort}:8081" $Image | Out-Null
    Invoke-CheckedDocker network connect --alias egress $modelNet $egress
    Invoke-CheckedDocker network connect $frontNet $egress
    Invoke-CheckedDocker start $egress | Out-Null
    $published = (Invoke-CheckedDocker port $egress 8081/tcp).Trim()
    $port = $published.Split(':')[-1]
    if ($port -ne $oldPort) { throw 'smoke_migration_changed_port' }
    $ingressOk = $false
    for ($i = 0; $i -lt 20; $i++) {
        try {
            $response = Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$port/" -TimeoutSec 2
            $body = if ($response.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($response.Content) } else { [string]$response.Content }
            if ($body -eq 'dat56-ingress-ok') { $ingressOk = $true; break }
        } catch { Start-Sleep -Milliseconds 100 }
    }
    if (-not $ingressOk) { throw 'smoke_ingress_failed' }
    'PASS entrada local → porteiro → gateway interno (porta aleatória)'
    'PASS migração reutiliza a porta do gateway antigo depois de liberá-la'
    Invoke-CheckedDocker exec $egress bash /app/egress-health.sh
    'PASS healthcheck da imagem: proxy 8080 e listener 8081'
    $noInternet = @'
const net = require('node:net');
const s = net.connect({host:'1.1.1.1',port:443});
s.setTimeout(1500);
s.on('connect',()=>{s.destroy();console.error('unexpected_direct_egress');process.exitCode=1});
s.on('error',()=>console.log('PASS sem conexão direta externa'));
s.on('timeout',()=>{s.destroy();console.log('PASS sem conexão direta externa (timeout)')});
'@
    Invoke-CheckedDocker exec $gateway node -e $noInternet
    Invoke-CheckedDocker run --rm --pull=never --network $modelNet --user 1000:1000 --memory 64m --memory-swap 64m --cpus 0.25 --read-only --cap-drop ALL --security-opt no-new-privileges $runtime node -e $noInternet
    $connectProof = @'
const http=require('node:http'); const tls=require('node:tls');
async function attempt(host,allowed) { await new Promise((resolve,reject)=>{
  const req=http.request({hostname:'egress',port:8080,method:'CONNECT',path:host+':443',agent:false});
  const timer=setTimeout(()=>{req.destroy();reject(Error('connect_timeout'))},8000);
  req.on('error',()=>{clearTimeout(timer);reject(Error('connect_error'))});
  req.on('connect',(res,raw)=>{
    if(!allowed) { raw.destroy();clearTimeout(timer);if(res.statusCode===403){console.log('PASS host fora da lista recusado');resolve()}else reject(Error('denial_failed'));return }
    if(res.statusCode!==200){raw.destroy();clearTimeout(timer);reject(Error('allow_failed'));return}
    const secure=tls.connect({socket:raw,servername:host,minVersion:'TLSv1.2',rejectUnauthorized:true});
    secure.on('error',()=>{clearTimeout(timer);reject(Error('tls_failed'))});
    secure.once('secureConnect',()=>{secure.destroy();clearTimeout(timer);console.log('PASS CONNECT+TLS verificado para example.com:443 (sem prompt/chave)');resolve()});
  }); req.end();
}) }
(async()=>{await attempt('not-listed.invalid',false);await attempt('example.com',true)})().catch(e=>{console.error(e.message);process.exitCode=1});
'@
    Invoke-CheckedDocker run --rm --pull=never --network $modelNet --user 1000:1000 --memory 64m --memory-swap 64m --cpus 0.25 --read-only --cap-drop ALL --security-opt no-new-privileges $runtime node -e $connectProof
    'Logs sanitizados do porteiro:'
    Invoke-CheckedDocker logs $egress
    'Memória amostrada (não é pico nem prova representativa de carga):'
    Invoke-CheckedDocker stats --no-stream --format '{{.MemUsage}}' $egress
} finally {
    & docker rm -f $egress $gateway 2>$null | Out-Null
    & docker network rm $modelNet $frontNet $outNet 2>$null | Out-Null
}
