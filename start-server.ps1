param(
  [int]$Port = 0,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PublicDir = Join-Path $RootDir 'public'
$EnvFile = Join-Path $RootDir '.env'

# Read .env defaults if present
$envMap = @{
  'TDX_CLIENT_ID'       = ''
  'TDX_CLIENT_SECRET'   = ''
  'PORT'                = '8787'
  'TDX_CITIES'          = 'Taipei,NewTaipei,Taoyuan,Hsinchu,HsinchuCounty,Taichung,Tainan,Kaohsiung,HualienCounty'
  'TDX_INCLUDE_FREEWAY' = 'true'
}

if (Test-Path $EnvFile) {
  Get-Content -Path $EnvFile -Encoding UTF8 | ForEach-Object {
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith('#') -and $line.Contains('=')) {
      $idx = $line.IndexOf('=')
      $k = $line.Substring(0, $idx).Trim()
      $v = $line.Substring($idx + 1).Trim().Trim('"').Trim("'")
      if ($k) { $envMap[$k] = $v }
    }
  }
}

if ($Port -le 0) {
  $parsedPort = 8787
  [void][int]::TryParse($envMap['PORT'], [ref]$parsedPort)
  $Port = if ($parsedPort -gt 0) { $parsedPort } else { 8787 }
}

$csharpSource = @'
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

public class VoltTwServer
{
    private readonly string _rootDir;
    private readonly string _publicDir;
    private readonly string _envPath;
    private readonly int _port;
    private TcpListener _listener;
    private volatile bool _running;

    private readonly object _cfgLock = new object();
    private string _clientId;
    private string _clientSecret;
    private List<string> _cities;
    private bool _includeFreeway;

    private readonly object _tokenLock = new object();
    private string _cachedToken;
    private DateTime _tokenExpiresUtc = DateTime.MinValue;

    private readonly object _cacheLock = new object();
    private Dictionary<string, object> _staticCache;
    private DateTime _staticCacheUtc = DateTime.MinValue;
    private string _staticCacheKey = "";
    private List<object> _liveCache;
    private DateTime _liveCacheUtc = DateTime.MinValue;
    private string _liveCacheKey = "";

    private static readonly JavaScriptSerializer Json = CreateSerializer();

    private static JavaScriptSerializer CreateSerializer()
    {
        var js = new JavaScriptSerializer();
        js.MaxJsonLength = 64 * 1024 * 1024;
        return js;
    }

    public VoltTwServer(string rootDir, string publicDir, string envPath, int port,
        string clientId, string clientSecret, string citiesCsv, bool includeFreeway)
    {
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | SecurityProtocolType.Tls11 | SecurityProtocolType.Tls;
        _rootDir = Path.GetFullPath(rootDir);
        _publicDir = Path.GetFullPath(publicDir);
        _envPath = Path.GetFullPath(envPath);
        _port = port;
        _clientId = clientId ?? "";
        _clientSecret = clientSecret ?? "";
        _cities = ParseCities(citiesCsv);
        _includeFreeway = includeFreeway;
    }

    private static List<string> ParseCities(string csv)
    {
        var list = new List<string>();
        if (string.IsNullOrWhiteSpace(csv)) return list;
        foreach (var part in csv.Split(','))
        {
            var c = part.Trim();
            if (!string.IsNullOrEmpty(c) && !list.Contains(c)) list.Add(c);
        }
        return list;
    }

    public void Start()
    {
        _listener = new TcpListener(IPAddress.Loopback, _port);
        _listener.Start();
        _running = true;

        Console.WriteLine("============================================================");
        Console.WriteLine("  VoltTW - 台灣 Tesla 各品牌即時電價與空位雷達 已啟動");
        Console.WriteLine("  網址: http://localhost:" + _port + "/");
        Console.WriteLine("  TDX 金鑰狀態: " + (HasCredentials() ? "已設定（可連線 TDX 即時資料）" : "未設定（預設展示模式，可於網頁設定填入）"));
        Console.WriteLine("  按 Ctrl+C 停止伺服器");
        Console.WriteLine("============================================================");

        while (_running)
        {
            try
            {
                var client = _listener.AcceptTcpClient();
                ThreadPool.QueueUserWorkItem(HandleClient, client);
            }
            catch (SocketException)
            {
                if (!_running) break;
            }
            catch (ObjectDisposedException)
            {
                break;
            }
        }
    }

    public void Stop()
    {
        _running = false;
        try { if (_listener != null) _listener.Stop(); } catch { }
    }

    private bool HasCredentials()
    {
        lock (_cfgLock)
        {
            return !string.IsNullOrWhiteSpace(_clientId) && !string.IsNullOrWhiteSpace(_clientSecret);
        }
    }

    private string MaskClientId(string id)
    {
        if (string.IsNullOrWhiteSpace(id)) return "";
        if (id.Length <= 8) return id.Substring(0, Math.Min(3, id.Length)) + "***";
        return id.Substring(0, 6) + "..." + id.Substring(id.Length - 4);
    }

    private void HandleClient(object state)
    {
        var client = (TcpClient)state;
        try
        {
            client.ReceiveTimeout = 10000;
            client.SendTimeout = 15000;
            using (client)
            using (var stream = client.GetStream())
            {
                var req = ReadHttpRequest(stream);
                if (req == null) return;
                RouteRequest(stream, req);
            }
        }
        catch
        {
            // Ignore abrupt client disconnects
        }
    }

    private class HttpReq
    {
        public string Method;
        public string Path;
        public Dictionary<string, string> Query = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        public Dictionary<string, string> Headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        public string Body = "";
    }

    private static HttpReq ReadHttpRequest(NetworkStream stream)
    {
        var headerBuf = new MemoryStream();
        var one = new byte[1];
        int match = 0;
        while (headerBuf.Length < 65536)
        {
            int n = stream.Read(one, 0, 1);
            if (n <= 0) return null;
            byte b = one[0];
            headerBuf.WriteByte(b);
            if ((match == 0 && b == 13) || (match == 1 && b == 10) || (match == 2 && b == 13) || (match == 3 && b == 10))
                match++;
            else
                match = (b == 13) ? 1 : 0;
            if (match == 4) break;
        }

        string headerText = Encoding.UTF8.GetString(headerBuf.ToArray());
        var lines = headerText.Split(new[] { "\r\n" }, StringSplitOptions.None);
        if (lines.Length == 0) return null;

        var firstParts = lines[0].Split(' ');
        if (firstParts.Length < 2) return null;

        var req = new HttpReq();
        req.Method = firstParts[0].Trim().ToUpperInvariant();
        string rawUrl = firstParts[1].Trim();
        int qIdx = rawUrl.IndexOf('?');
        if (qIdx >= 0)
        {
            req.Path = Uri.UnescapeDataString(rawUrl.Substring(0, qIdx));
            string qs = rawUrl.Substring(qIdx + 1);
            foreach (var pair in qs.Split('&'))
            {
                if (string.IsNullOrEmpty(pair)) continue;
                int eq = pair.IndexOf('=');
                if (eq >= 0)
                    req.Query[Uri.UnescapeDataString(pair.Substring(0, eq))] = Uri.UnescapeDataString(pair.Substring(eq + 1).Replace('+', ' '));
                else
                    req.Query[Uri.UnescapeDataString(pair)] = "";
            }
        }
        else
        {
            req.Path = Uri.UnescapeDataString(rawUrl);
        }

        for (int i = 1; i < lines.Length; i++)
        {
            if (string.IsNullOrEmpty(lines[i])) break;
            int col = lines[i].IndexOf(':');
            if (col > 0)
            {
                req.Headers[lines[i].Substring(0, col).Trim()] = lines[i].Substring(col + 1).Trim();
            }
        }

        if (req.Headers.ContainsKey("Content-Length"))
        {
            int len = 0;
            if (int.TryParse(req.Headers["Content-Length"], out len) && len > 0 && len <= 1048576)
            {
                var bodyBytes = new byte[len];
                int readTotal = 0;
                while (readTotal < len)
                {
                    int r = stream.Read(bodyBytes, readTotal, len - readTotal);
                    if (r <= 0) break;
                    readTotal += r;
                }
                req.Body = Encoding.UTF8.GetString(bodyBytes, 0, readTotal);
            }
        }

        return req;
    }

    private void RouteRequest(NetworkStream stream, HttpReq req)
    {
        if (req.Method == "OPTIONS")
        {
            WriteResponse(stream, 204, "No Content", "text/plain", new byte[0]);
            return;
        }

        if (req.Path == "/api/health" && req.Method == "GET")
        {
            WriteJson(stream, 200, new Dictionary<string, object> {
                { "ok", true },
                { "engine", "powershell-dotnet" },
                { "port", _port },
                { "hasTdxCredentials", HasCredentials() },
                { "timestamp", DateTime.UtcNow.ToString("o") }
            });
            return;
        }

        if (req.Path == "/api/config" && req.Method == "GET")
        {
            WriteJson(stream, 200, GetConfigSnapshot());
            return;
        }

        if (req.Path == "/api/config" && req.Method == "POST")
        {
            HandleUpdateConfig(stream, req);
            return;
        }

        if (req.Path == "/api/tdx/test" && req.Method == "GET")
        {
            HandleTdxTest(stream);
            return;
        }

        if (req.Path == "/api/tdx/stations" && req.Method == "GET")
        {
            HandleTdxStations(stream, req);
            return;
        }

        if (req.Method == "GET" || req.Method == "HEAD")
        {
            ServeStatic(stream, req.Path, req.Method == "HEAD");
            return;
        }

        WriteJson(stream, 404, new Dictionary<string, object> { { "ok", false }, { "error", "Not Found" } });
    }

    private Dictionary<string, object> GetConfigSnapshot()
    {
        lock (_cfgLock)
        {
            return new Dictionary<string, object> {
                { "ok", true },
                { "hasTdxCredentials", !string.IsNullOrWhiteSpace(_clientId) && !string.IsNullOrWhiteSpace(_clientSecret) },
                { "clientIdMasked", MaskClientId(_clientId) },
                { "cities", new List<string>(_cities) },
                { "includeFreeway", _includeFreeway },
                { "engine", "powershell-dotnet" }
            };
        }
    }

    private void HandleUpdateConfig(NetworkStream stream, HttpReq req)
    {
        try
        {
            var data = Json.Deserialize<Dictionary<string, object>>(req.Body ?? "{}");
            if (data == null) data = new Dictionary<string, object>();

            bool clearCreds = data.ContainsKey("clearCredentials") && Convert.ToBoolean(data["clearCredentials"]);
            bool persist = data.ContainsKey("persist") && Convert.ToBoolean(data["persist"]);
            bool testConn = !data.ContainsKey("testConnection") || Convert.ToBoolean(data["testConnection"]);

            lock (_cfgLock)
            {
                if (clearCreds)
                {
                    _clientId = "";
                    _clientSecret = "";
                }
                else
                {
                    if (data.ContainsKey("clientId") && data["clientId"] != null)
                        _clientId = data["clientId"].ToString().Trim();
                    if (data.ContainsKey("clientSecret") && data["clientSecret"] != null)
                    {
                        var sec = data["clientSecret"].ToString().Trim();
                        if (!string.IsNullOrEmpty(sec)) _clientSecret = sec;
                    }
                }

                if (data.ContainsKey("cities") && data["cities"] is ArrayList)
                {
                    var nextCities = new List<string>();
                    foreach (var item in (ArrayList)data["cities"])
                    {
                        var s = (item ?? "").ToString().Trim();
                        if (!string.IsNullOrEmpty(s)) nextCities.Add(s);
                    }
                    if (nextCities.Count > 0) _cities = nextCities;
                }

                if (data.ContainsKey("includeFreeway"))
                    _includeFreeway = Convert.ToBoolean(data["includeFreeway"]);

                if (persist) SaveEnvFile();
            }

            lock (_tokenLock)
            {
                _cachedToken = null;
                _tokenExpiresUtc = DateTime.MinValue;
            }
            lock (_cacheLock)
            {
                _staticCache = null;
                _liveCache = null;
            }

            bool tokenOk = false;
            string message = clearCreds ? "已清除 TDX 金鑰並切換回展示模式" : "設定已更新";
            if (!clearCreds && testConn && HasCredentials())
            {
                string err;
                int exp;
                tokenOk = TryAcquireTdxToken(out err, out exp);
                message = tokenOk
                    ? "TDX OAuth2 驗證成功！已可讀取全台即時充電槍狀態。"
                    : "TDX 驗證失敗：" + err;
            }

            WriteJson(stream, 200, new Dictionary<string, object> {
                { "ok", true },
                { "tokenOk", tokenOk },
                { "message", message },
                { "config", GetConfigSnapshot() }
            });
        }
        catch (Exception ex)
        {
            WriteJson(stream, 400, new Dictionary<string, object> {
                { "ok", false },
                { "error", "無法解析設定資料：" + ex.Message }
            });
        }
    }

    private void SaveEnvFile()
    {
        var sb = new StringBuilder();
        sb.AppendLine("# VoltTW TDX 設定檔（由網頁設定介面自動儲存）");
        sb.AppendLine("TDX_CLIENT_ID=" + _clientId);
        sb.AppendLine("TDX_CLIENT_SECRET=" + _clientSecret);
        sb.AppendLine("PORT=" + _port);
        sb.AppendLine("TDX_CITIES=" + string.Join(",", _cities.ToArray()));
        sb.AppendLine("TDX_INCLUDE_FREEWAY=" + (_includeFreeway ? "true" : "false"));
        File.WriteAllText(_envPath, sb.ToString(), new UTF8Encoding(false));
    }

    private bool TryAcquireTdxToken(out string error, out int expiresIn)
    {
        error = "";
        expiresIn = 0;
        string cid, csec;
        lock (_cfgLock)
        {
            cid = _clientId;
            csec = _clientSecret;
        }
        if (string.IsNullOrWhiteSpace(cid) || string.IsNullOrWhiteSpace(csec))
        {
            error = "尚未填入 TDX Client ID 或 Client Secret";
            return false;
        }

        lock (_tokenLock)
        {
            if (!string.IsNullOrEmpty(_cachedToken) && DateTime.UtcNow < _tokenExpiresUtc.AddSeconds(-60))
            {
                expiresIn = (int)(_tokenExpiresUtc - DateTime.UtcNow).TotalSeconds;
                return true;
            }

            try
            {
                var url = "https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token";
                var req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "POST";
                req.ContentType = "application/x-www-form-urlencoded";
                req.Timeout = 12000;
                string form = "grant_type=client_credentials&client_id=" + Uri.EscapeDataString(cid)
                    + "&client_secret=" + Uri.EscapeDataString(csec);
                byte[] payload = Encoding.UTF8.GetBytes(form);
                req.ContentLength = payload.Length;
                using (var rs = req.GetRequestStream()) rs.Write(payload, 0, payload.Length);

                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    var body = sr.ReadToEnd();
                    var obj = Json.Deserialize<Dictionary<string, object>>(body);
                    if (obj != null && obj.ContainsKey("access_token"))
                    {
                        _cachedToken = obj["access_token"].ToString();
                        int exp = obj.ContainsKey("expires_in") ? Convert.ToInt32(obj["expires_in"]) : 86400;
                        _tokenExpiresUtc = DateTime.UtcNow.AddSeconds(exp);
                        expiresIn = exp;
                        return true;
                    }
                    error = "TDX 未回傳 access_token";
                    return false;
                }
            }
            catch (WebException wex)
            {
                string detail = wex.Message;
                try
                {
                    if (wex.Response != null)
                    {
                        using (var sr = new StreamReader(wex.Response.GetResponseStream(), Encoding.UTF8))
                        {
                            detail = sr.ReadToEnd();
                        }
                    }
                }
                catch { }
                error = detail;
                return false;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }
    }

    private void HandleTdxTest(NetworkStream stream)
    {
        string err;
        int exp;
        bool ok = TryAcquireTdxToken(out err, out exp);
        WriteJson(stream, ok ? 200 : 400, new Dictionary<string, object> {
            { "ok", ok },
            { "expiresIn", exp },
            { "message", ok ? "TDX 連線與金鑰驗證正常" : err }
        });
    }

    private string FetchTdxJson(string url, string token, out string err)
    {
        err = null;
        try
        {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "GET";
            req.Timeout = 15000;
            req.Headers["Authorization"] = "Bearer " + token;
            req.Headers["Accept-Encoding"] = "gzip, deflate";
            req.Accept = "application/json";

            using (var resp = (HttpWebResponse)req.GetResponse())
            {
                Stream s = resp.GetResponseStream();
                string enc = (resp.ContentEncoding ?? "").ToLowerInvariant();
                if (enc.Contains("gzip")) s = new GZipStream(s, CompressionMode.Decompress);
                else if (enc.Contains("deflate")) s = new DeflateStream(s, CompressionMode.Decompress);
                using (var sr = new StreamReader(s, Encoding.UTF8))
                {
                    return sr.ReadToEnd();
                }
            }
        }
        catch (WebException wex)
        {
            err = wex.Message;
            return null;
        }
        catch (Exception ex)
        {
            err = ex.Message;
            return null;
        }
    }

    private List<object> FetchTdxListWithFallback(string[] candidateUrls, string token, string cityTag, bool isFreeway, List<string> errors)
    {
        var result = new List<object>();
        string lastErr = null;
        foreach (var url in candidateUrls)
        {
            string err;
            string raw = FetchTdxJson(url, token, out err);
            if (raw != null)
            {
                try
                {
                    var parsed = Json.DeserializeObject(raw);
                    IEnumerable items = parsed as IEnumerable;
                    // Handle wrapped TDX objects like { Stations: [...] } or { ConnectorLiveStatuses: [...] }
                    if (parsed is Dictionary<string, object>)
                    {
                        var dict = (Dictionary<string, object>)parsed;
                        foreach (var kv in dict)
                        {
                            if (kv.Value is object[] || kv.Value is ArrayList)
                            {
                                items = (IEnumerable)kv.Value;
                                break;
                            }
                        }
                    }
                    if (items != null)
                    {
                        foreach (var it in items)
                        {
                            var map = it as Dictionary<string, object>;
                            if (map != null)
                            {
                                map["_sourceCity"] = cityTag;
                                map["_isFreeway"] = isFreeway;
                                result.Add(map);
                            }
                        }
                    }
                    return result;
                }
                catch (Exception ex)
                {
                    lastErr = "JSON解析失敗: " + ex.Message;
                }
            }
            else
            {
                lastErr = err;
            }
        }
        if (!string.IsNullOrEmpty(lastErr))
        {
            errors.Add((isFreeway ? "Freeway" : cityTag) + ": " + lastErr);
        }
        return result;
    }

    private void HandleTdxStations(NetworkStream stream, HttpReq req)
    {
        if (!HasCredentials())
        {
            WriteJson(stream, 200, new Dictionary<string, object> {
                { "ok", false },
                { "mode", "demo" },
                { "error", "尚未設定 TDX Client ID / Client Secret" }
            });
            return;
        }

        string err;
        int exp;
        if (!TryAcquireTdxToken(out err, out exp))
        {
            WriteJson(stream, 502, new Dictionary<string, object> {
                { "ok", false },
                { "mode", "error" },
                { "error", "TDX OAuth2 取得 Token 失敗：" + err }
            });
            return;
        }

        string token;
        lock (_tokenLock) { token = _cachedToken; }

        List<string> cities;
        bool includeFreeway;
        lock (_cfgLock)
        {
            cities = new List<string>(_cities);
            includeFreeway = _includeFreeway;
        }
        if (req.Query.ContainsKey("cities") && !string.IsNullOrWhiteSpace(req.Query["cities"]))
            cities = ParseCities(req.Query["cities"]);
        if (req.Query.ContainsKey("freeway"))
            includeFreeway = req.Query["freeway"].Equals("true", StringComparison.OrdinalIgnoreCase);
        bool forceRefresh = req.Query.ContainsKey("refresh") && req.Query["refresh"] == "1";

        string cacheKey = string.Join(",", cities.ToArray()) + "|" + includeFreeway;
        var errors = new List<string>();
        Dictionary<string, object> staticBundle = null;
        List<object> liveStatuses = null;

        lock (_cacheLock)
        {
            if (!forceRefresh && _staticCache != null && _staticCacheKey == cacheKey
                && (DateTime.UtcNow - _staticCacheUtc).TotalMinutes < 10)
            {
                staticBundle = _staticCache;
            }
            if (!forceRefresh && _liveCache != null && _liveCacheKey == cacheKey
                && (DateTime.UtcNow - _liveCacheUtc).TotalSeconds < 45)
            {
                liveStatuses = _liveCache;
            }
        }

        if (staticBundle == null)
        {
            var stations = new List<object>();
            var connectors = new List<object>();
            var rates = new List<object>();

            foreach (var city in cities)
            {
                string cEnc = Uri.EscapeDataString(city);
                stations.AddRange(FetchTdxListWithFallback(new[] {
                    "https://tdx.transportdata.tw/api/basic/v1/EV/Station/City/" + cEnc + "?$format=JSON",
                    "https://tdx.transportdata.tw/api/basic/v1/EV/City/" + cEnc + "/Station?$format=JSON"
                }, token, city, false, errors));

                connectors.AddRange(FetchTdxListWithFallback(new[] {
                    "https://tdx.transportdata.tw/api/basic/v1/EV/Connector/City/" + cEnc + "?$format=JSON",
                    "https://tdx.transportdata.tw/api/basic/v1/EV/City/" + cEnc + "/Connector?$format=JSON"
                }, token, city, false, errors));

                rates.AddRange(FetchTdxListWithFallback(new[] {
                    "https://tdx.transportdata.tw/api/basic/v1/EV/ChargingRate/City/" + cEnc + "?$format=JSON"
                }, token, city, false, errors));
            }

            if (includeFreeway)
            {
                stations.AddRange(FetchTdxListWithFallback(new[] {
                    "https://tdx.transportdata.tw/api/basic/v1/EV/Station/Freeway?$format=JSON",
                    "https://tdx.transportdata.tw/api/basic/v1/EV/Freeway/Station?$format=JSON"
                }, token, "Freeway", true, errors));

                connectors.AddRange(FetchTdxListWithFallback(new[] {
                    "https://tdx.transportdata.tw/api/basic/v1/EV/Connector/Freeway?$format=JSON",
                    "https://tdx.transportdata.tw/api/basic/v1/EV/Freeway/Connector?$format=JSON"
                }, token, "Freeway", true, errors));

                rates.AddRange(FetchTdxListWithFallback(new[] {
                    "https://tdx.transportdata.tw/api/basic/v1/EV/ChargingRate/Freeway?$format=JSON"
                }, token, "Freeway", true, errors));
            }

            staticBundle = new Dictionary<string, object> {
                { "stations", stations },
                { "connectors", connectors },
                { "chargingRates", rates }
            };

            lock (_cacheLock)
            {
                _staticCache = staticBundle;
                _staticCacheUtc = DateTime.UtcNow;
                _staticCacheKey = cacheKey;
            }
        }

        if (liveStatuses == null)
        {
            liveStatuses = new List<object>();
            foreach (var city in cities)
            {
                string cEnc = Uri.EscapeDataString(city);
                liveStatuses.AddRange(FetchTdxListWithFallback(new[] {
                    "https://tdx.transportdata.tw/api/basic/v1/EV/ConnectorLiveStatus/City/" + cEnc + "?$format=JSON",
                    "https://tdx.transportdata.tw/api/basic/v1/EV/City/" + cEnc + "/ConnectorLiveStatus?$format=JSON"
                }, token, city, false, errors));
            }
            if (includeFreeway)
            {
                liveStatuses.AddRange(FetchTdxListWithFallback(new[] {
                    "https://tdx.transportdata.tw/api/basic/v1/EV/ConnectorLiveStatus/Freeway?$format=JSON",
                    "https://tdx.transportdata.tw/api/basic/v1/EV/Freeway/ConnectorLiveStatus?$format=JSON"
                }, token, "Freeway", true, errors));
            }

            lock (_cacheLock)
            {
                _liveCache = liveStatuses;
                _liveCacheUtc = DateTime.UtcNow;
                _liveCacheKey = cacheKey;
            }
        }

        var stList = (List<object>)staticBundle["stations"];
        var cnList = (List<object>)staticBundle["connectors"];
        var rtList = (List<object>)staticBundle["chargingRates"];

        WriteJson(stream, 200, new Dictionary<string, object> {
            { "ok", true },
            { "mode", "tdx" },
            { "fetchedAt", DateTime.UtcNow.ToString("o") },
            { "stats", new Dictionary<string, object> {
                { "stationsRaw", stList.Count },
                { "connectorsRaw", cnList.Count },
                { "liveStatusRaw", liveStatuses.Count },
                { "ratesRaw", rtList.Count }
            }},
            { "stations", stList },
            { "connectors", cnList },
            { "liveStatuses", liveStatuses },
            { "chargingRates", rtList },
            { "errors", errors }
        });
    }

    private void ServeStatic(NetworkStream stream, string reqPath, bool headOnly)
    {
        string rel = (reqPath ?? "/").TrimStart('/');
        if (string.IsNullOrEmpty(rel)) rel = "index.html";
        rel = rel.Replace('/', Path.DirectorySeparatorChar);

        string fullPath = Path.GetFullPath(Path.Combine(_publicDir, rel));
        if (!fullPath.StartsWith(_publicDir, StringComparison.OrdinalIgnoreCase) || !File.Exists(fullPath))
        {
            WriteJson(stream, 404, new Dictionary<string, object> { { "ok", false }, { "error", "檔案不存在" } });
            return;
        }

        byte[] content = headOnly ? new byte[0] : File.ReadAllBytes(fullPath);
        string mime = GetMimeType(Path.GetExtension(fullPath));
        WriteResponse(stream, 200, "OK", mime, content);
    }

    private static string GetMimeType(string ext)
    {
        switch ((ext ?? "").ToLowerInvariant())
        {
            case ".html": return "text/html; charset=utf-8";
            case ".css":  return "text/css; charset=utf-8";
            case ".js":   return "application/javascript; charset=utf-8";
            case ".mjs":  return "application/javascript; charset=utf-8";
            case ".json": return "application/json; charset=utf-8";
            case ".svg":  return "image/svg+xml";
            case ".png":  return "image/png";
            case ".jpg":  return "image/jpeg";
            case ".ico":  return "image/x-icon";
            default:      return "application/octet-stream";
        }
    }

    private void WriteJson(NetworkStream stream, int code, object data)
    {
        string json = Json.Serialize(data);
        byte[] bytes = Encoding.UTF8.GetBytes(json);
        WriteResponse(stream, code, code == 200 ? "OK" : "Error", "application/json; charset=utf-8", bytes);
    }

    private static void WriteResponse(NetworkStream stream, int statusCode, string reason, string contentType, byte[] body)
    {
        var sb = new StringBuilder();
        sb.AppendFormat("HTTP/1.1 {0} {1}\r\n", statusCode, reason);
        sb.AppendFormat("Content-Type: {0}\r\n", contentType);
        sb.AppendFormat("Content-Length: {0}\r\n", body.Length);
        sb.Append("Cache-Control: no-cache\r\n");
        sb.Append("Access-Control-Allow-Origin: *\r\n");
        sb.Append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
        sb.Append("Access-Control-Allow-Headers: Content-Type\r\n");
        sb.Append("Connection: close\r\n\r\n");
        byte[] head = Encoding.ASCII.GetBytes(sb.ToString());
        stream.Write(head, 0, head.Length);
        if (body.Length > 0) stream.Write(body, 0, body.Length);
        stream.Flush();
    }
}
'@

Add-Type -TypeDefinition $csharpSource -ReferencedAssemblies @('System.Web.Extensions')

$includeFreeway = $envMap['TDX_INCLUDE_FREEWAY'] -ne 'false'
$server = New-Object VoltTwServer(
  $RootDir,
  $PublicDir,
  $EnvFile,
  $Port,
  $envMap['TDX_CLIENT_ID'],
  $envMap['TDX_CLIENT_SECRET'],
  $envMap['TDX_CITIES'],
  $includeFreeway
)

if (-not $NoBrowser) {
  Start-Job -ScriptBlock {
    param($p)
    Start-Sleep -Milliseconds 800
    Start-Process ("http://localhost:" + $p + "/")
  } -ArgumentList $Port | Out-Null
}

try {
  $server.Start()
} finally {
  $server.Stop()
}
