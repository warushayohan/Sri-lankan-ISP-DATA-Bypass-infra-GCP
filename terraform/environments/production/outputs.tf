# ==============================================================================
# Single All-in-One VPN & Web Management Portal Outputs (GCP Production)
# ==============================================================================

# 1. Single All-in-One Web Portal & Gateway IP
output "web_portal_public_ip" {
  description = "Static Public IP of the All-in-One Web Management & VPN Server"
  value = coalesce(
    try(module.gcp_control_plane_portal[0].portal_public_ip, null),
    "Not Deployed"
  )
}

output "web_portal_url" {
  description = "Public Web Portal URL (Management Dashboard & Client Onboarding)"
  value = coalesce(
    try(module.gcp_control_plane_portal[0].portal_web_url, null),
    "Not Deployed"
  )
}

output "control_plane_api_url" {
  description = "Backend API Endpoint URL"
  value = coalesce(
    try(module.gcp_control_plane_portal[0].portal_api_url, null),
    "Not Deployed"
  )
}

output "v2ray_bypass_endpoint" {
  description = "VLESS WebSocket+TLS Port 443 Endpoint for ISP Unlimited Packages"
  value = coalesce(
    try("${module.gcp_control_plane_portal[0].portal_public_ip}:443", null),
    "Not Deployed"
  )
}
