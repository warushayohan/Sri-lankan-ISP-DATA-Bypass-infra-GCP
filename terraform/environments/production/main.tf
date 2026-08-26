# ==============================================================================
# Multi-Cloud V2Ray/SNI Bypass Infrastructure (GCP Production)
# Production Environment Root Configuration
# ==============================================================================

terraform {
  required_version = ">= 1.5.0"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

# ------------------------------------------------------------------------------
# 1. Cloud Provider Configurations
# ------------------------------------------------------------------------------
provider "google" {
  project         = var.gcp_project_id
  region          = var.gcp_region
  request_timeout = "10m"
}

# ------------------------------------------------------------------------------
# 2. GCP Deployment: Single All-in-One VPN & Web Portal VM
# ------------------------------------------------------------------------------
module "gcp_control_plane_portal" {
  count              = var.enable_gcp ? 1 : 0
  source             = "../../modules/gcp_control_plane"
  project_id         = var.gcp_project_id
  region             = var.gcp_region
  zone               = var.gcp_zone
  machine_type       = "e2-small"
  network_name       = "vpn-gcp-prod-vpc"
  subnet_cidr        = "10.200.1.0/24"
  admin_allowed_ips  = var.admin_allowed_ips

  labels = {
    environment = var.environment
    provider    = "gcp"
    role        = "vpn-all-in-one-portal"
  }
}


