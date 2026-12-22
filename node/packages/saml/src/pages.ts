import type { ServerResponse } from 'node:http'
import { xml } from './xml.js'

/** Posts the Response to the service provider's Assertion Consumer Service from an auto-submitting form. */
export const post = (res: ServerResponse, acs: string, samlResponse: string, relayState?: string) => {
  const field = (name: string, value: string) => `<input type="hidden" name="${name}" value="${xml(value)}">`
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(
    `<!DOCTYPE html><html><body onload="document.forms[0].submit()"><form method="post" action="${xml(acs)}">` +
      field('SAMLResponse', Buffer.from(samlResponse).toString('base64')) + (relayState === undefined ? '' : field('RelayState', relayState)) +
      `<noscript><button>Continue</button></noscript></form></body></html>`,
  )
}

/** A refused request, on a page: never posted to an ACS URL not yet trusted. */
export const refuse = (res: ServerResponse, detail: string) => void res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' }).end(`SAML request refused: ${detail}`)
