import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'

const nonPublic = new BlockList()
for (const [net, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]] as const)
  nonPublic.addSubnet(net, prefix, 'ipv4')
for (const [net, prefix] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) nonPublic.addSubnet(net, prefix, 'ipv6')

/**
 * Whether every address the host resolves to is public: no fetching a client document from the provider's own network.
 * A clear refusal before the fetch; the connection itself is checked again when it opens (see `fetch` above).
 */
export async function isPublicHost(host: string) {
  const name = host.replace(/^\[|\]$/g, '')
  const addresses = isIP(name) ? [{ address: name, family: isIP(name) }] : await lookup(name, { all: true }).catch(() => [])

  return (
    addresses.length > 0 &&
    addresses.every(({ address }) => {
      const ip = address.replace(/^::ffff:(?=\d+\.)/i, '') // IPv4-mapped IPv6 is the IPv4 address
      return !nonPublic.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4')
    })
  )
}
