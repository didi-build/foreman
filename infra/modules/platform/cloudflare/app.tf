# Foreman's app on the cluster's one public host name (ADR 0126 decision 5, D-584, N-96 option (a)).
# Two Workers routes share the name with the tunnel:
#
# - `<host>/*` goes to the app's Worker, the one that also serves the app's staging name.
# - `<host>/api/*` names no Worker. Cloudflare picks the most specific pattern, and a route with no
#   Worker takes its requests past Workers to the record's origin (developers.cloudflare.com,
#   Workers "Routes", read 2026-11-07 and 2026-12-22). That origin is the tunnel, so GitHub's
#   webhook, the planning chat and the app's service keep their way in.
#
# The `/api` route is made first and removed last, so no plan ever sends `/api` to the Worker.

variable "app" {
  description = "Foreman's app on the receiver's host name (ADR 0126): the in-cluster Service of its server, for exactly its routes under /api/app, and the Worker that serves everything outside /api. Null adds neither."

  type = object({
    service_url = string
    worker      = string
  })

  default = null

  validation {
    condition     = var.app == null || can(regex("^http://[a-z0-9-]+\\.[a-z0-9-]+\\.svc\\.cluster\\.local:[0-9]+$", var.app.service_url))
    error_message = "The app's route may forward only to an in-cluster Service (http://<service>.<namespace>.svc.cluster.local:<port>)."
  }

  validation {
    condition     = var.app == null || var.receiver_tunnel != null
    error_message = "The app shares the receiver's host name, so it needs the receiver's tunnel."
  }
}

resource "cloudflare_workers_route" "app_api" {
  count   = var.app == null ? 0 : 1
  zone_id = var.settings["zone_id"]
  pattern = "${var.receiver_tunnel.hostname}/api/*"
}

resource "cloudflare_workers_route" "app" {
  count   = var.app == null ? 0 : 1
  zone_id = var.settings["zone_id"]
  pattern = "${var.receiver_tunnel.hostname}/*"
  script  = var.app.worker

  depends_on = [cloudflare_workers_route.app_api]
}
