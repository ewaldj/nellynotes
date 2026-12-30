// Einfärbung für Cisco-Konfigurationen (IOS, IOS-XE, NX-OS) im Format von highlight.js.
const INTERFACE = /\b(?:(?:TenGigabit|TwentyFiveGig|FortyGigabit|HundredGig|Gigabit|Fast)?Ethernet|Gi|Te|Fa|Eth|Loopback|Tunnel|Port-channel|Vlan|Serial|mgmt)\s?\d+(?:[/.:]\d+)*\b/;

export function cisco(): any {
  return {
    name: "Cisco Config",
    aliases: ["ios", "cisco-ios"],
    case_insensitive: true,
    keywords: {
      $pattern: /[a-z][a-z0-9_-]*/,
      keyword:
        "aaa access-class access-group access-list address area banner boot channel-group class class-map clock configure copy crypto default description duplex enable encapsulation end exit feature hostname interface ip ipv6 key line logging login mode monitor name neighbor network no ntp password policy-map redistribute remark route route-map router secret service set show snmp-server spanning-tree speed standby switchport transport username version vlan vrf vtp write license",
      built_in: "ahp bgp dhcp eigrp esp glbp gre hsrp http https icmp igmp ospf pim radius rip ssh tacacs tcp telnet udp vrrp bootpc bootps tftp",
      literal: "active any auto eq extended gt host in inbound input lt neq off on out output passive range standard trunk access",
    },
    contains: [
      { scope: "comment", match: /^\s*!.*$/ },
      { scope: "comment", match: /^\s*remark\b.*$/ },
      // Eingabeaufforderung wie "Router(config-if)#"
      { scope: "meta", match: /^[a-z][\w.-]*(?:\([^)\n]*\))?[#>]/ },
      { match: [/\bdescription/, /\s+/, /.+$/], scope: { 1: "keyword", 3: "string" } },
      { match: [/^(?:interface|router|line|vlan|class-map|policy-map|route-map|ip access-list (?:extended|standard)|key chain|vrf definition)/, /\s+/, /.+$/], scope: { 1: "keyword", 3: "title" } },
      { scope: "addition", match: /\b(?:no shutdown|permit)\b/ },
      { scope: "deletion", match: /\b(?:shutdown|deny)\b/ },
      { scope: "type", match: INTERFACE },
      { scope: "number", match: /\b\d{1,3}(?:\.\d{1,3}){3}(?:\/\d{1,2})?\b/ },
      { scope: "number", match: /\b\d+\b/ },
      { scope: "string", match: /"[^"\n]*"/ },
    ],
  };
}
