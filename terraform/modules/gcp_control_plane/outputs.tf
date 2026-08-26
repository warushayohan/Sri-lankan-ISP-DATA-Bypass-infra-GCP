output "portal_instance_id" {
  description = "Compute Instance ID of the Web Management Portal"
  value       = google_compute_instance.portal_node.id
}

output "portal_public_ip" {
  description = "Dedicated Static External Public IP allocated on GCP"
  value       = google_compute_address.portal_static_ip.address
}

output "portal_web_url" {
  description = "Public HTTP Web Portal URL"
  value       = "http://${google_compute_address.portal_static_ip.address}"
}

output "portal_api_url" {
  description = "Public Backend API endpoint URL"
  value       = "http://${google_compute_address.portal_static_ip.address}:4000"
}
