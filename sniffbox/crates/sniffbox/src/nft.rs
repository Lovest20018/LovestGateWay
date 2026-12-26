// Copyright (c) 2026, https://blog.03k.org. All rights reserved.

use crate::ip_rules::TELEGRAM_CIDRS;
use ipnet::Ipv4Net;
use std::process::Command;

const TABLE: &str = "ppgw";
const CHAIN_INPUT: &str = "ppgw_input";
const CHAIN_TPROXY: &str = "ppgw_tproxy";

const OPENPORT_DPORT: &str = "dport 1080";

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct NftFacts {
    pub openport_open: Option<bool>,

    pub scope: Option<String>,
    pub udp_open: Option<bool>,
}

pub fn read_facts(pool: Option<Ipv4Net>) -> NftFacts {
    let Some(text) = list_table("ip") else {
        return NftFacts::default();
    };
    let fakeip = std::env::var("PPGW_ACCESS_MODE").as_deref() == Ok("fakeip");
    let interface = std::env::var("PPGW_INTERFACE").unwrap_or_default();
    let expected = pool
        .filter(|_| fakeip)
        .map(|net| (net.trunc(), interface.as_str()));
    let mut facts = parse_facts(&text, expected);
    if fakeip
        && (expected.is_none()
            || (std::env::var("PPGW_IPV6").as_deref() == Ok("yes")
                && !list_table("ip6").is_some_and(|v6| valid_scope(&v6, None, &interface))))
    {
        facts.scope = None;
    }
    facts
}

fn list_table(family: &str) -> Option<String> {
    for bin in ["/usr/sbin/nft", "nft"] {
        let out = match Command::new(bin)
            .args(["list", "table", family, TABLE])
            .output()
        {
            Ok(o) => o,
            Err(_) => continue,
        };
        if !out.status.success() {
            continue;
        }
        return String::from_utf8(out.stdout).ok();
    }
    None
}

// nft list prints one rule per line, but wraps interval elements across lines.
// Require a unique, complete block. Anonymous protocol sets also contain braces.
fn block<'a>(text: &'a str, header: &str) -> Option<Vec<&'a str>> {
    let mut lines = text.lines().map(str::trim);
    lines.find(|line| *line == header)?;
    let mut depth = 1;
    let mut body = Vec::new();
    while let Some(line) = lines.next() {
        depth += line.matches('{').count() as i32 - line.matches('}').count() as i32;
        if depth <= 0 {
            return (line == "}" && !lines.any(|l| l == header)).then_some(body);
        }
        if !line.is_empty() {
            body.push(line);
        }
    }
    None
}

fn telegram_set(text: &str, ipv4: bool) -> Option<()> {
    let version = if ipv4 { 4 } else { 6 };
    let body = block(text, &format!("set telegram_ipv{version} {{"))?.join(" ");
    let elements = body
        .strip_prefix(&format!(
            "type ipv{version}_addr flags interval elements = {{"
        ))?
        .strip_suffix('}')?;
    // Without auto-merge both Debian versions retain each DC as a canonical CIDR.
    // Sort rather than deduplicate: repeated entries must fail too.
    let mut actual: Vec<_> = elements.split(',').map(str::trim).collect();
    let mut expected: Vec<_> = TELEGRAM_CIDRS
        .iter()
        .copied()
        .filter(|cidr| cidr.contains('.') == ipv4)
        .collect();
    actual.sort_unstable();
    expected.sort_unstable();
    (actual == expected).then_some(())
}

// Only the IPv4 chain has a pool. Match the complete ordered interception path
// so an earlier TPROXY, an extra verdict or an unused set cannot certify scope.
fn valid_scope(text: &str, pool: Option<Ipv4Net>, interface: &str) -> bool {
    let (family, chain, guard, proto, local, target) = match pool {
        Some(net) => (
            "ip",
            "ppgw_tproxy",
            format!("ip daddr != {net} ip daddr != @telegram_ipv4 return"),
            "ip protocol",
            "localnetwork",
            "127.0.0.1:1081",
        ),
        None => (
            "ip6",
            "ppgw_tproxy6",
            "ip6 daddr != @telegram_ipv6 return".to_owned(),
            "meta l4proto",
            "localnetwork6",
            "[::1]:1081",
        ),
    };
    let Some(table) = text
        .trim()
        .strip_prefix(&format!("table {family} ppgw {{"))
        .and_then(|t| t.strip_suffix('}'))
    else {
        return false;
    };
    // Reject an additional prerouting path outside the guarded chain as well.
    if interface.is_empty()
        || table.matches("hook prerouting ").count() != 1
        || telegram_set(table, pool.is_some()).is_none()
    {
        return false;
    }
    let Some(rules) = block(table, &format!("chain {chain} {{")) else {
        return false;
    };
    let [hook, ingress, scope, protocols, lo, bypass, fib, rest @ ..] = rules.as_slice() else {
        return false;
    };
    let rest = rest.strip_prefix(&["udp dport 443 reject"]).unwrap_or(rest);
    let [udp, tcp] = rest else { return false };
    let tproxy = |rule: &str, transport: &str| {
        matches!(
            rule.strip_prefix(&format!(
                "{proto} {transport} tproxy to {target} meta mark set "
            )),
            Some("0x00000001" | "1")
        )
    };
    *hook == "type filter hook prerouting priority mangle; policy accept;"
        && *ingress == format!("iifname != \"{interface}\" return")
        && *scope == guard
        && *protocols == format!("{proto} != {{ tcp, udp }} return")
        && *lo == "iif \"lo\" return"
        && *bypass == format!("{family} daddr @{local} return")
        && *fib == "fib daddr type local return"
        && (*udp == format!("{proto} udp drop") || tproxy(udp, "udp"))
        && tproxy(tcp, "tcp")
}

fn parse_facts(text: &str, expected: Option<(Ipv4Net, &str)>) -> NftFacts {
    let mut facts = NftFacts::default();
    let mut chain: Option<&str> = None;

    let mut full = true;
    let mut tcp = false;
    for line in text.lines() {
        let line = line.trim();
        if line == "}" {
            chain = None;
            continue;
        }
        if let Some(name) = chain_header(line) {
            chain = match name {
                CHAIN_INPUT => {
                    facts.openport_open = Some(true);
                    Some(CHAIN_INPUT)
                }
                CHAIN_TPROXY => {
                    facts.udp_open = Some(true);
                    Some(CHAIN_TPROXY)
                }
                _ => None,
            };
            continue;
        }
        match chain {
            Some(CHAIN_INPUT) if is_drop(line) && line.contains(OPENPORT_DPORT) => {
                facts.openport_open = Some(false);
            }
            Some(CHAIN_TPROXY) => {
                if is_drop(line) && is_udp_rule(line) {
                    facts.udp_open = Some(false);
                }
                if line.starts_with("ip daddr != ") || line == "return" {
                    full = false;
                }
                if line.starts_with("ip protocol tcp tproxy to 127.0.0.1:1081 ") {
                    tcp = true;
                }
            }
            _ => {}
        }
    }
    facts.scope = match expected {
        Some((pool, iface)) => {
            valid_scope(text, Some(pool), iface).then(|| format!("fakeip:{pool}+telegram"))
        }
        None if full && tcp && !text.contains("telegram_ipv4") => Some("full".to_owned()),
        _ => None,
    };
    facts
}

fn chain_header(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("chain ")?;
    let (name, tail) = rest.split_once(' ')?;
    tail.trim().starts_with('{').then_some(name)
}

fn is_drop(line: &str) -> bool {
    line.split_whitespace().any(|w| w == "drop")
}

fn is_udp_rule(line: &str) -> bool {
    let w: Vec<&str> = line.split_whitespace().collect();
    w.windows(2)
        .any(|p| matches!(p, ["l4proto", "udp"] | ["protocol", "udp"]))
}

#[cfg(test)]
mod tests {
    use super::*;

    const OPEN: &str = r#"table ip ppgw {
	set localnetwork {
		typeof ip daddr
		flags interval
		elements = { 10.0.0.0/8 }
	}

	chain ppgw_tproxy {
		type filter hook prerouting priority mangle; policy accept;
		ip protocol != { tcp, udp } return
		iif "lo" return
		ip daddr @localnetwork return
		fib daddr type local return
		meta l4proto udp tproxy to 127.0.0.1:1081 meta mark set 1
		ip protocol tcp tproxy to 127.0.0.1:1081 meta mark set 1
	}

	chain ppgw_input {
		type filter hook input priority filter; policy accept;
	}
}
"#;

    const CLOSED: &str = r#"table ip ppgw {
	chain ppgw_tproxy {
		type filter hook prerouting priority mangle; policy accept;
		iif "lo" return
		udp dport 443 reject
		meta l4proto udp drop
		ip protocol tcp tproxy to 127.0.0.1:1081 meta mark set 1
	}

	chain ppgw_input {
		type filter hook input priority filter; policy accept;
		iifname "lo" accept
		meta l4proto { tcp, udp } th dport 1080 drop
	}
}
"#;

    #[test]
    fn empty_input_chain_means_openport_open() {
        let f = parse_facts(OPEN, None);
        assert_eq!(
            f.openport_open,
            Some(true),
            "empty ppgw_input = not blocked"
        );
        assert_eq!(f.udp_open, Some(true), "udp tproxy rule = udp allowed");
    }

    #[test]
    fn scope_requires_an_effective_chain_and_a_valid_guard() {
        assert_eq!(parse_facts(OPEN, None).scope.as_deref(), Some("full"));
        assert_eq!(parse_facts("chain ppgw_tproxy {\n}", None).scope, None);
        assert_eq!(fake_scope(OPEN), None);
    }

    // From nft list table ip ppgw on Debian 12 and 13 (unrelated sets omitted).
    const GUARDED: &str = r#"table ip ppgw {
    set telegram_ipv4 {
        type ipv4_addr
        flags interval
        elements = { 91.105.192.0/23, 91.108.4.0/22,
                     91.108.8.0/21, 91.108.16.0/21,
                     91.108.56.0/22, 95.161.64.0/20,
                     149.154.160.0/20, 185.76.151.0/24 }
    }
    chain ppgw_tproxy {
        type filter hook prerouting priority mangle; policy accept;
        iifname != "ens18" return
        ip daddr != 7.0.0.0/8 ip daddr != @telegram_ipv4 return
        ip protocol != { tcp, udp } return
        iif "lo" return
        ip daddr @localnetwork return
        fib daddr type local return
        udp dport 443 reject
        ip protocol udp tproxy to 127.0.0.1:1081 meta mark set 0x00000001
        ip protocol tcp tproxy to 127.0.0.1:1081 meta mark set 0x00000001
    }
}
"#;

    fn fake_scope(text: &str) -> Option<String> {
        parse_facts(text, Some(("7.0.0.0/8".parse().unwrap(), "ens18"))).scope
    }

    #[test]
    fn fakeip_requires_exact_pool_and_all_dcs_before_interception() {
        assert_eq!(
            fake_scope(GUARDED).as_deref(),
            Some("fakeip:7.0.0.0/8+telegram")
        );
        for (from, to) in [
            ("7.0.0.0/8", "6.0.0.0/7"),
            ("91.108.4.0/22", "91.108.0.0/21"),
            ("91.108.4.0/22,", ""),
            ("91.108.4.0/22", "91.108.8.0/21"),
            ("91.108.4.0/22", "91.108.4.0/22, 8.8.8.0/24"),
            ("flags interval", "flags dynamic"),
            ("set telegram_ipv4", "set unused"),
            ("ip daddr != @telegram_ipv4 ", ""),
            ("@telegram_ipv4", "@localnetwork"),
            ("ens18", "ens19"),
            (
                "chain ppgw_tproxy {",
                "chain extra {\n type filter hook prerouting priority raw; policy accept;\n}\n chain ppgw_tproxy {",
            ),
            ("ip daddr != 7", "return\n        ip daddr != 7"),
            (
                "ip daddr != 7",
                "ip protocol tcp tproxy to 127.0.0.1:1081 meta mark set 1\n        ip daddr != 7",
            ),
            ("tcp tproxy", "udp tproxy"),
            ("0x00000001", "0x00000002"),
        ] {
            let changed = GUARDED.replace(from, to);
            assert_ne!(changed, GUARDED);
            assert_eq!(fake_scope(&changed), None, "{from} -> {to}");
        }
        assert_eq!(fake_scope(GUARDED.trim_end_matches(['}', '\n'])), None);
    }

    #[test]
    fn ipv6_has_only_telegram_dcs_and_allows_udp_disabled() {
        let text = r#"table ip6 ppgw {
    set telegram_ipv6 {
        type ipv6_addr
        flags interval
        elements = { 2001:67c:4e8::/48,
                     2001:b28:f23c::/47,
                     2001:b28:f23f::/48,
                     2a0a:f280::/32 }
    }
    chain ppgw_tproxy6 {
        type filter hook prerouting priority mangle; policy accept;
        iifname != "ens18" return
        ip6 daddr != @telegram_ipv6 return
        meta l4proto != { tcp, udp } return
        iif "lo" return
        ip6 daddr @localnetwork6 return
        fib daddr type local return
        meta l4proto udp drop
        meta l4proto tcp tproxy to [::1]:1081 meta mark set 0x00000001
    }
}
"#;
        assert!(valid_scope(text, None, "ens18"));
        for changed in [
            text.replace("2001:b28:f23c::/47", "2001:b28:f23c::/46"),
            text.replace("2001:b28:f23f::/48,", ""),
            text.replace("ip6 daddr != @telegram_ipv6 return", "return"),
        ] {
            assert!(!valid_scope(&changed, None, "ens18"));
        }
    }

    #[test]
    fn drop_rules_are_detected() {
        let f = parse_facts(CLOSED, None);
        assert_eq!(f.openport_open, Some(false), "dport 1080 drop = blocked");
        assert_eq!(f.udp_open, Some(false), "meta l4proto udp drop = blocked");
    }

    #[test]
    fn tcp_tproxy_rule_is_not_read_as_udp() {
        let text = "table ip ppgw {\n\tchain ppgw_tproxy {\n\t\tip protocol tcp tproxy to 127.0.0.1:1081 meta mark set 1\n\t}\n}\n";
        assert_eq!(parse_facts(text, None).udp_open, Some(true));
        assert!(!is_udp_rule("ip protocol tcp tproxy to 127.0.0.1:1081"));
        assert!(is_udp_rule("meta l4proto udp drop"));
    }

    #[test]
    fn dport_1080_in_another_chain_is_ignored() {
        let text = "table ip ppgw {\n\tchain other {\n\t\ttcp dport 1080 drop\n\t}\n\n\tchain ppgw_input {\n\t\ttype filter hook input priority filter; policy accept;\n\t}\n}\n";
        assert_eq!(parse_facts(text, None).openport_open, Some(true));
    }

    #[test]
    fn missing_chains_stay_unknown() {
        assert_eq!(parse_facts("", None), NftFacts::default());
        assert_eq!(
            parse_facts("table ip nat {\n\tchain prerouting {\n\t}\n}\n", None),
            NftFacts::default()
        );
        let only_input =
            "table ip ppgw {\n\tchain ppgw_input {\n\t\tiifname \"lo\" accept\n\t}\n}\n";
        let f = parse_facts(only_input, None);
        assert_eq!(f.openport_open, Some(true));
        assert_eq!(
            f.udp_open, None,
            "no ppgw_tproxy chain = unknown, not false"
        );
    }

    #[test]
    fn reading_a_missing_table_is_not_a_panic() {
        let _ = read_facts(None);
    }
}
