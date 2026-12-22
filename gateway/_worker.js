// Same-origin gateway for an external DNS subdomain. No client-controlled target.
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (!['api.spinor4d.com', 'spinor-lite-api.pages.dev'].includes(url.hostname))
      return new Response('Unknown host', { status: 404 })
    if (url.protocol !== 'https:') {
      url.protocol = 'https:'
      return Response.redirect(url.href, 308)
    }
    const dest = new URL(url.href)
    dest.host = 'spinor-lite.spinor-46e.workers.dev'
    const upstream = new Request(dest.href, request)
    if (env.API) return env.API.fetch(upstream)
    return fetch(upstream, {redirect:'manual'})
  }
}
