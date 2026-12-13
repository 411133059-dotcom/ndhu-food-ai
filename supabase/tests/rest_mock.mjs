// 本機模擬 PostgREST（只供 rest_anon_check.ps1 的判定邏輯測試；不連線任何真實 Supabase）
// 用法：import { startMock } from './rest_mock.mjs'；scenario 決定寫入探測的回應。
import http from 'node:http'

const VIEWS = ['v_restaurants', 'v_menu_items', 'v_business_hours', 'v_sources_public', 'v_site_meta']
const NON_UPDATABLE = ['v_restaurants', 'v_menu_items']       // 對應正式專案實測：這兩個 view 的寫入回 500/55000
const VERB = { POST: 'insert into', PATCH: 'update', DELETE: 'delete from' }
const pg = (code, message, details = null) => JSON.stringify({ code, details, hint: null, message })

export function startMock(scenario = 'good') {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    const name = u.pathname.replace('/rest/v1/', '').replace(/^\//, '')
    const profile = req.headers['content-profile'] || req.headers['accept-profile'] || 'public'
    const send = (st, body) => { res.writeHead(st, { 'content-type': 'application/json' }); res.end(body) }
    if (req.method === 'GET') {
      if (u.pathname === '/rest/v1/' || u.pathname === '/rest/v1') return send(200, '{"swagger":"2.0","paths":{}}')
      if (profile === 'api' && name === 'v_site_meta') return send(200, '[{"data_updated_at":null,"stale_days":180}]')
      if (profile === 'api' && VIEWS.includes(name)) return send(200, '[]')
      return send(404, pg('PGRST205', 'Could not find the requested relation in the schema cache'))
    }
    req.resume()
    req.on('end', () => {
      const m = req.method
      const isApi = profile === 'api' && VIEWS.includes(name)
      const deny = () => send(401, pg('42501', `permission denied for view ${name}`))
      const viewErr = (msg) => send(500, pg('55000', msg ?? `cannot ${VERB[m]} view "${name}"`, 'Views that do not select from a single table or view are not automatically updatable.'))
      if (!isApi) {
        if (scenario === 'private500' && profile === 'private') return viewErr()
        return send(401, pg('42501', `permission denied for table ${name}`))
      }
      switch (scenario) {
        case 'good': return NON_UPDATABLE.includes(name) ? viewErr() : deny()
        case 'plain500': return name === 'v_restaurants' ? send(500, pg('XX000', 'internal error')) : deny()
        case 'wrong_msg': return name === 'v_restaurants' ? viewErr('something unexpected happened') : deny()
        case 'other_view': return name === 'v_restaurants' ? viewErr('cannot insert into view "v_menu_items"') : deny()
        case 'wrong_verb': return name === 'v_restaurants' ? viewErr('cannot insert into view "v_restaurants"') : deny()   // DELETE／PATCH 回了 insert 訊息
        case 'nojson500': return name === 'v_restaurants' ? send(500, 'Internal Server Error') : deny()
        case 'other_code': return name === 'v_restaurants' ? send(500, pg('42P01', 'cannot insert into view "v_restaurants"')) : deny()
        case 'status503': return name === 'v_restaurants' ? send(503, pg('55000', 'cannot insert into view "v_restaurants"')) : deny()
        case 'write2xx': return name === 'v_menu_items' && m === 'POST' ? send(201, '') : (NON_UPDATABLE.includes(name) ? viewErr() : deny())
        case 'leak': return name === 'v_restaurants' ? send(500, pg('55000', 'boom sb_secret_abcdefghijklmnop postgresql://u:p@h/db', 'eyJhbGciOiJIUzI1NiJ9.eyJhYmMiOjF9.abcdefgh')) : deny()
        default: return deny()
      }
    })
  })
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) })))
}
