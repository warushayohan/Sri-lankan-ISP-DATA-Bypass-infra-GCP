variable "environment" {
  description = "Environment name"
  type        = string
  default     = "production"
}

variable "enable_gcp" {
  description = "Enable GCP Edge & Control Plane resources"
  type        = bool
  default     = true
}

# GCP Variables
variable "gcp_project_id" {
  description = "GCP Project ID"
  type        = string
}

variable "gcp_region" {
  description = "GCP Primary Region"
  type        = string
  default     = "asia-southeast1"
}

variable "gcp_zone" {
  description = "GCP Primary Zone"
  type        = string
  default     = "asia-southeast1-a"
}


# Admin Security & Whitelist
variable "admin_allowed_ips" {
  description = "List of IPv4 CIDR blocks allowed to access the Web Portal & Admin API (ports 80, 4000)"
  type        = list(string)
  default     = ["112.135.74.31/32"]
}

