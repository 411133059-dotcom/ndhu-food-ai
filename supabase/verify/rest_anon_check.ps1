# ============================================================================
# 志學食光｜正式環境 REST 匿名驗證（Windows PowerShell 5.1）
#   驗證項目：5 個公開 views 可讀且欄位白名單正確；private／quota 無法經 REST 讀寫；匿名寫入全部被拒；
#            回應不含金鑰／內部欄位；公開資料符合 180 天與關聯規則；行動電話格式提醒（人工確認）。
#   只使用 publishable key（sb_publishable_…；SecureString 輸入，不顯示、不儲存、不寫檔）。拒絕 secret／service_role。
#   會送出的寫入類請求（POST／PATCH／DELETE）全部指向「不存在的主鍵」或「不可寫的 view」，預期全部被拒；
#   只要有任何 2xx 就判定失敗並提醒你立即檢查權限。HTTP 5xx 一律視為失敗，唯一例外：api view 的寫入回 HTTP 500＋SQLSTATE 55000＋
#   「cannot insert into／update／delete from view」（view 不可更新，PostgreSQL 在權限檢查前就拒絕），並顯示 code／message；其他 5xx 一律失敗。
# 執行：powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<本檔完整路徑>"
#   （自動化測試可預先設定環境變數 NDHU_VERIFY_URL、NDHU_VERIFY_KEY 跳過輸入；只可放 publishable key）
# ============================================================================
& {
  $ErrorActionPreference = 'Stop'
  $base = $env:NDHU_VERIFY_URL
  if (-not $base) { $base = Read-Host "Project URL (https://xxxx.supabase.co)" }
  $base = $base.Trim().TrimEnd('/')
  $key = $env:NDHU_VERIFY_KEY
  if (-not $key) {
    $sec = Read-Host "Publishable key (sb_publishable_...)" -AsSecureString
    $key = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
  }
  if (-not $key.StartsWith("sb_publishable_") -or $key -match 'secret|service_role') { Write-Host "這不是 publishable key（必須以 sb_publishable_ 開頭）。請停止，不要使用 secret／service_role 金鑰。" -ForegroundColor Red; return }
  if ($base -notmatch '^https://' -and $base -notmatch '^http://(localhost|127\.0\.0\.1)') { Write-Host "Project URL 必須是 https。" -ForegroundColor Red; return }

  Add-Type -AssemblyName System.Web.Extensions
  $js = New-Object System.Web.Script.Serialization.JavaScriptSerializer
  $js.MaxJsonLength = 2147483647
  $results = New-Object System.Collections.ArrayList
  function Add-Result([string]$id, [string]$item, [bool]$ok, [string]$detail) { [void]$results.Add([pscustomobject]@{ id = $id; item = $item; result = $(if ($ok) { "PASS" } else { "FAIL" }); detail = $detail }) }

  function Invoke-Rest([string]$method, [string]$path, [hashtable]$extra, [string]$body) {
    $req = [System.Net.HttpWebRequest]::Create($base + $path)
    $req.Method = $method; $req.Timeout = 30000; $req.AllowAutoRedirect = $false
    $req.Headers.Add("apikey", $key)                               # 只送 apikey（不送 Authorization）
    $req.Accept = "application/json"
    foreach ($k in $extra.Keys) { $req.Headers.Add($k, $extra[$k]) }
    if ($body) { $req.ContentType = "application/json"; $b = [Text.Encoding]::UTF8.GetBytes($body); $req.ContentLength = $b.Length; $s = $req.GetRequestStream(); $s.Write($b, 0, $b.Length); $s.Close() }
    $status = 0; $text = ""
    try { $resp = $req.GetResponse() } catch [System.Net.WebException] { $resp = $_.Exception.Response; if (-not $resp) { return [pscustomobject]@{ status = -1; body = $_.Exception.Message } } }
    $status = [int]$resp.StatusCode
    $rs = New-Object IO.StreamReader($resp.GetResponseStream(), [Text.Encoding]::UTF8); $text = $rs.ReadToEnd(); $rs.Close(); $resp.Close()
    return [pscustomobject]@{ status = $status; body = $text }
  }

  # ---------- 錯誤內容解析（只取 PostgREST 回傳的 code／message／details，輸出前遮蔽金鑰與連線字串）----------
  function Scrub([string]$s, [int]$max = 160) {
    if (-not $s) { return "" }
    $s = [regex]::Replace($s, 'sb_(secret|publishable)_[A-Za-z0-9_\-]+|eyJ[A-Za-z0-9_\-]{8,}(\.[A-Za-z0-9_\-]+){0,2}|postgres(ql)?://\S+|service_role', '[已遮蔽]', 'IgnoreCase')
    $s = ($s -replace '\s+', ' ').Trim()
    if ($s.Length -gt $max) { $s = $s.Substring(0, $max) + "…" }
    return $s
  }
  function Get-PgErr($r) {
    $o = [pscustomobject]@{ code = ""; message = ""; details = ""; json = $false }
    try {
      $j = $js.DeserializeObject($r.body)
      if ($j -is [System.Collections.IDictionary]) {
        $o.json = $true
        if ($j.ContainsKey("code") -and $null -ne $j["code"]) { $o.code = [string]$j["code"] }
        if ($j.ContainsKey("message") -and $null -ne $j["message"]) { $o.message = [string]$j["message"] }
        if ($j.ContainsKey("details") -and $null -ne $j["details"]) { $o.details = [string]$j["details"] }
      }
    } catch { }
    return $o
  }
  # 寫入探測的判定：回傳 ok（是否為「預期拒絕」）與給人看的說明。
  #   2xx、連線失敗、其他任何 5xx（含無法解析的 500）一律不通過。
  #   唯一例外（只限 api 的 view，$viewName 有值時）：HTTP 500 且 SQLSTATE 55000 且訊息明確寫「cannot insert into／update／delete from view "<該 view>"」，
  #   這是 PostgreSQL 在權限檢查之前就以「view 不可更新」拒絕，不是伺服器故障；前提是 verify_formal_schema.sql 已確認 anon 對 api views 沒有任何寫入權限。
  function Judge-Write($r, [string]$method, [string]$viewName) {
    $verb = @{ POST = "insert into"; PATCH = "update"; DELETE = "delete from" }[$method]
    $st = $r.status
    if ($st -eq -1) { return [pscustomobject]@{ ok = $false; text = "$method 連線失敗" } }
    if ($st -ge 200 -and $st -lt 300) { return [pscustomobject]@{ ok = $false; text = "$method HTTP $st ← 匿名寫入成功，權限有洞" } }
    if ($st -ge 500) {
      $e = Get-PgErr $r
      $info = "$method HTTP $st" + $(if ($e.code) { "｜$($e.code)" }) + $(if ($e.message) { "｜" + (Scrub $e.message) }) + $(if ($e.details) { "｜" + (Scrub $e.details) })
      if ($viewName -and $st -eq 500 -and $e.json -and $e.code -eq "55000" -and $e.message -match ('^cannot ' + [regex]::Escape($verb) + ' view "' + [regex]::Escape($viewName) + '"$')) {
        return [pscustomobject]@{ ok = $true; text = "$info（預期：view 不可更新）" }
      }
      return [pscustomobject]@{ ok = $false; text = "$info ← 非預期的伺服器錯誤" }
    }
    return [pscustomobject]@{ ok = $true; text = "$method HTTP $st" }
  }

  # ---------- 1. 五個公開 views ----------
  $cols = @{
    v_restaurants   = 'restaurant_id,code,name,address,phone,store_types,cuisines,operation_confirmed_at,hours_confirmed_at,hours_is_stale,hours_all_days_known,schedule_alert,hours_note,source_id,completeness,data_updated_at,min_spend_twd,min_spend_basis,surcharge_per_person_twd,cost_complete,dining_note,hours_source_id'
    v_menu_items    = 'item_id,code,restaurant_id,name,description,price_twd,price_confirmed_at,price_is_stale,role,is_meal,vegetarian,dish_kinds,source_id,price_mode,weight_unit_g,price_evidence,price_status,avail_weekdays,avail_from,avail_until,avail_note'
    v_business_hours= 'restaurant_id,weekday,day_status,open_time,close_time,is_24h'
    v_sources_public= 'source_id,source_type,public_label,retrieved_on'
    v_site_meta     = 'data_updated_at,stale_days'
  }
  $data = @{}; $allText = ""
  $n = 0
  foreach ($v in $cols.Keys) {
    $n++
    $all = New-Object System.Collections.ArrayList; $ok = $true; $why = ""
    for ($off = 0; $off -lt 20000; $off += 1000) {
      $r = Invoke-Rest "GET" "/rest/v1/$v`?select=$($cols[$v])&limit=1000&offset=$off" @{ "Accept-Profile" = "api" } $null
      if ($r.status -ne 200) { $ok = $false; $why = "HTTP $($r.status)（必須是 200）"; break }
      $allText += $r.body
      $rows = $js.DeserializeObject($r.body)
      foreach ($x in $rows) { [void]$all.Add($x) }
      if ($rows.Count -lt 1000) { break }
    }
    $data[$v] = $all
    if ($ok -and $all.Count -gt 0) {
      $expect = $cols[$v] -split ','
      $got = @($all[0].Keys)
      $diff = Compare-Object $expect $got
      if ($diff) { $ok = $false; $why = "欄位與白名單不符：" + (($diff | ForEach-Object { $_.InputObject }) -join ',') }
    }
    Add-Result "V$n" "$v 可讀且欄位白名單正確" $ok $(if ($ok) { "$($all.Count) 筆" } else { $why })
  }

  # ---------- 2. 不該暴露的介面 ----------
  $probe = @(
    @{ id = "X1"; path = "/rest/v1/restaurants?limit=1"; prof = "private"; name = "private.restaurants" },
    @{ id = "X2"; path = "/rest/v1/menu_items?limit=1"; prof = "private"; name = "private.menu_items" },
    @{ id = "X3"; path = "/rest/v1/admin_notes?limit=1"; prof = "private"; name = "private.admin_notes" },
    @{ id = "X4"; path = "/rest/v1/change_log?limit=1"; prof = "private"; name = "private.change_log" },
    @{ id = "X5"; path = "/rest/v1/ai_quota_daily?limit=1"; prof = "quota"; name = "quota.ai_quota_daily" },
    @{ id = "X6"; path = "/rest/v1/restaurants?limit=1"; prof = $null; name = "public 預設 schema 的 restaurants" }
  )
  foreach ($p in $probe) {
    $h = @{}; if ($p.prof) { $h["Accept-Profile"] = $p.prof }
    $r = Invoke-Rest "GET" $p.path $h $null
    $okc = @(401, 403, 404, 406) -contains $r.status
    $leak = $r.body -match '"(code|name|address|note|private_contact)"'
    Add-Result $p.id "$($p.name) 不能經 REST 讀取" ($okc -and -not ($r.status -eq 200)) "HTTP $($r.status)$(if ($r.status -ge 500) { $e = Get-PgErr $r; '｜' + $e.code + '｜' + (Scrub $e.message) + '（5xx 不算通過）' })"
    $allText += $r.body
  }
  $root = Invoke-Rest "GET" "/rest/v1/" @{ "Accept-Profile" = "api" } $null
  $rootOk = ($root.status -ne 200) -or (($root.body -notmatch 'private|quota|admin_notes|change_log'))
  Add-Result "X7" "OpenAPI 根路徑不暴露 private／quota 結構" ($rootOk -and $root.status -lt 500) "HTTP $($root.status)"

  # ---------- 3. 匿名寫入全部被拒 ----------
  $zero = "00000000-0000-0000-0000-000000000000"
  $w = 0
  foreach ($v in $cols.Keys) {
    $w++
    $hdr = @{ "Content-Profile" = "api"; "Prefer" = "return=minimal" }
    $j = @(
      (Judge-Write (Invoke-Rest "POST" "/rest/v1/$v" $hdr '{"code":"__verify_probe__"}') "POST" $v),
      (Judge-Write (Invoke-Rest "PATCH" "/rest/v1/$v`?code=eq.__verify_probe__" $hdr '{"name":"x"}') "PATCH" $v),
      (Judge-Write (Invoke-Rest "DELETE" "/rest/v1/$v`?code=eq.__verify_probe__" $hdr $null) "DELETE" $v)
    )
    $badJ = @($j | Where-Object { -not $_.ok })
    Add-Result "W$w" "匿名不能寫入 api.$v（POST／PATCH／DELETE）" ($badJ.Count -eq 0) (($j | ForEach-Object { $_.text }) -join "；")
  }
  foreach ($t in @("restaurants", "menu_items", "admin_notes")) {   # 資料表：不接受任何 5xx（含 55000）
    $a = Judge-Write (Invoke-Rest "POST" "/rest/v1/$t" @{ "Content-Profile" = "private"; "Prefer" = "return=minimal" } '{"code":"__verify_probe__"}') "POST" $null
    $d = Judge-Write (Invoke-Rest "DELETE" "/rest/v1/$t`?restaurant_id=eq.$zero" @{ "Content-Profile" = "private"; "Prefer" = "return=minimal" } $null) "DELETE" $null
    Add-Result "W_$t" "匿名不能寫入 private.$t" ($a.ok -and $d.ok) ($a.text + "；" + $d.text)
  }

  # ---------- 4. 敏感資料掃描（所有成功回應的文字）----------
  $rxs = [ordered]@{ "secret key" = 'sb_secret_[A-Za-z0-9_\-]{8,}'; "JWT" = 'eyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{4,}'; "service_role" = 'service_role';
                     "連線字串" = 'postgres(?:ql)?://'; "私鑰" = '-----BEGIN'; "Google API key" = 'AIza[0-9A-Za-z_\-]{20,}';
                     "內部欄位" = 'etl_row_hash|internal_note|private_contact|updated_via|admin_notes|spicy_level|main_ingredients' }
  foreach ($k in $rxs.Keys) { $m = [regex]::Matches($allText, $rxs[$k], 'IgnoreCase').Count; Add-Result "S_$k" "公開回應不含「$k」" ($m -eq 0) "$m 處" }

  # ---------- 5. 資料規則（180 天、關聯、旗標一致）----------
  $tz = try { [TimeZoneInfo]::FindSystemTimeZoneById("Taipei Standard Time") } catch { [TimeZoneInfo]::Local }
  $today = [TimeZoneInfo]::ConvertTime([DateTime]::UtcNow, $tz).Date
  function Age($s) { if (-not $s) { return $null }; return ($today - [DateTime]::ParseExact($s.Substring(0, 10), "yyyy-MM-dd", $null)).Days }
  $dRest = $data["v_restaurants"]; $dMenu = $data["v_menu_items"]; $dHours = $data["v_business_hours"]; $dSrc = $data["v_sources_public"]; $dMeta = $data["v_site_meta"]
  $stale = if ($dMeta.Count) { [int]$dMeta[0]["stale_days"] } else { -1 }
  Add-Result "D0" "v_site_meta.stale_days = 180" ($stale -eq 180) "$stale"
  $badOp = @($dRest | Where-Object { $a = Age $_["operation_confirmed_at"]; ($null -eq $a) -or $a -lt 0 -or $a -gt 180 })
  Add-Result "D1" "公開店家的營運確認日期都在 0～180 天內" ($badOp.Count -eq 0) "違規 $($badOp.Count) 間"
  $badH = @($dRest | Where-Object { $a = Age $_["hours_confirmed_at"]; $exp = (($null -eq $a) -or $a -lt 0 -or $a -gt 180); [bool]$_["hours_is_stale"] -ne $exp })
  Add-Result "D2" "hours_is_stale 旗標與日期一致" ($badH.Count -eq 0) "不一致 $($badH.Count) 間"
  $badP = @($dMenu | Where-Object { if ($null -eq $_["price_twd"]) { $false } else { $a = Age $_["price_confirmed_at"]; $exp = (($null -eq $a) -or $a -lt 0 -or $a -gt 180); [bool]$_["price_is_stale"] -ne $exp } })
  Add-Result "D3" "price_is_stale 旗標與日期一致" ($badP.Count -eq 0) "不一致 $($badP.Count) 道"
  $ids = @{}; foreach ($r in $dRest) { $ids[[string]$r["restaurant_id"]] = $true }
  $orphM = @($dMenu | Where-Object { -not $ids.ContainsKey([string]$_["restaurant_id"]) }); $orphH = @($dHours | Where-Object { -not $ids.ContainsKey([string]$_["restaurant_id"]) })
  Add-Result "D4" "餐點與營業時間只屬於公開店家" (($orphM.Count + $orphH.Count) -eq 0) "餐點 $($orphM.Count)／時間 $($orphH.Count) 筆孤立"
  $withPrice = @{}; foreach ($m in $dMenu) { if ((@('on_site','not_provided') -contains $m["price_mode"]) -or ($null -ne $m["price_twd"] -and -not [bool]$m["price_is_stale"])) { $withPrice[[string]$m["restaurant_id"]] = $true } }
  $noPrice = @($dRest | Where-Object { -not $withPrice.ContainsKey([string]$_["restaurant_id"]) })
  Add-Result "D5" "每間公開店家至少有一道明確計價的餐點（有效價格／現場標價／價格未提供）" ($noPrice.Count -eq 0) "違規 $($noPrice.Count) 間"
  $srcIds = @{}; foreach ($s in $dSrc) { $srcIds[[string]$s["source_id"]] = $true }
  $noSrc = @($dRest | Where-Object { $_["source_id"] -and -not $srcIds.ContainsKey([string]$_["source_id"]) })
  Add-Result "D6" "店家引用的資料來源都有公開" ($noSrc.Count -eq 0) "缺 $($noSrc.Count) 間"
  $dup = @($dRest | Group-Object { $_["code"] } | Where-Object { $_.Count -gt 1 })
  Add-Result "D7" "店家代碼不重複" ($dup.Count -eq 0) "重複 $($dup.Count) 個"
  $badRole = @($dMenu | Where-Object { @('main','drink','side','dessert','set_meal','other') -notcontains $_["role"] -or @('yes','no','unknown') -notcontains $_["is_meal"] })
  Add-Result "D8" "餐點角色與 is_meal 值合法" ($badRole.Count -eq 0) "違規 $($badRole.Count) 道"

  # ---------- 輸出 ----------
  $results | Format-Table id, result, item, detail -AutoSize -Wrap | Out-String -Width 220 | Write-Host
  $mob = @($dRest | Where-Object { $_["phone"] -and ([string]$_["phone"] -replace '[\s\-]', '') -match '^(\+?886)?0?9\d{8}$' })
  if ($mob.Count) {
    Write-Host "【人工確認】以下公開電話看起來是手機號碼；請確認是店家公開的營業聯絡方式，不是私人電話：" -ForegroundColor Yellow
    $mob | ForEach-Object { Write-Host ("  " + $_["code"] + " " + $_["name"]) }
  }
  $fail = @($results | Where-Object { $_.result -eq "FAIL" })
  Write-Host ("公開店家 {0}、餐點 {1}、營業時間 {2}、來源 {3}" -f $dRest.Count, $dMenu.Count, $dHours.Count, $dSrc.Count)
  if ($fail.Count -eq 0) { Write-Host "全部通過（$($results.Count) 項）。" -ForegroundColor Green } else { Write-Host "失敗 $($fail.Count) 項 / 共 $($results.Count) 項：請依上表處理後重跑。" -ForegroundColor Red }
  $key = $null
}
