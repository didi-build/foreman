# Foreman's own Windmill on a host name of its own (ADR 0136, D-645): one rule on the receiver's
# tunnel, to Windmill's in-cluster Service, and one proxied DNS record. Windmill checks its own login
# and tokens, so the rule passes every path. Set only after Windmill's first login is replaced
# (.github/scripts/windmill-setup.sh).

variable "windmill" {
  description = "Windmill's public host name on the zone and the in-cluster Service URL the tunnel routes it to. Null makes no route and no DNS record."

  type = object({
    hostname    = string
    service_url = string
  })

  default = null

  validation {
    condition     = var.windmill == null || can(regex("^http://[a-z0-9-]+\\.[a-z0-9-]+\\.svc\\.cluster\\.local:[0-9]+$", var.windmill.service_url))
    error_message = "The tunnel may route only to an in-cluster Service (http://<service>.<namespace>.svc.cluster.local:<port>)."
  }

  validation {
    condition     = var.windmill == null || var.receiver_tunnel != null
    error_message = "Windmill is reached through the receiver's tunnel, so it needs receiver_tunnel."
  }

  validation {
    condition     = var.windmill == null || !contains([for slug in try(var.project_staging.slugs, []) : "${slug}.${var.project_staging.domain}"], var.windmill.hostname)
    error_message = "A project in didi-build/foreman-projects has Windmill's host name."
  }
}

resource "cloudflare_dns_record" "windmill" {
  count   = var.windmill == null ? 0 : 1
  zone_id = var.settings["zone_id"]
  name    = var.windmill.hostname
  type    = "CNAME"
  content = "${cloudflare_zero_trust_tunnel_cloudflared.receiver[0].id}.cfargotunnel.com"
  proxied = true
  ttl     = 1 # automatic
  comment = "Foreman's own Windmill through the receiver's tunnel (ADR 0136)"
}
