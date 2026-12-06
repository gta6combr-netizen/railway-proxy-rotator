# Railway Proxy Rotator

## Deploy
1. Deploy this repository as a Railway service.
2. Add Variables:
   - `ROTATOR_USER`: private username for client authentication
   - `ROTATOR_PASS`: strong private password
   - `UPSTREAM_PROXIES`: semicolon-separated upstreams in `host:port:username:password` format
   - `PORT`: Railway normally supplies this; otherwise use `8080`
3. Use the rotator service's private Railway hostname from the client:
   - `HTTP_PROXY=http://ROTATOR_USER:ROTATOR_PASS@rotator-service.railway.internal:PORT`
   - `HTTPS_PROXY=http://ROTATOR_USER:ROTATOR_PASS@rotator-service.railway.internal:PORT`

## Important
- This is a basic CONNECT/HTTP proxy round-robin prototype, not production hardened.
- It rotates by connection, not necessarily per individual HTTP request.
- Test carefully; upstream providers may require IP allowlisting or different authentication.
- Never expose this service publicly without authentication, rate limiting, and monitoring.
- Do not commit proxy credentials to Git. Put them in Railway Variables.
- Credentials containing `:` or `;` need escaping support, which this simple format does not provide.
