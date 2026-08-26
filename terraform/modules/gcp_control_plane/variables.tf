variable "project_id" {
  description = "GCP Project ID"
  type        = string
}

variable "region" {
  description = "GCP Region"
  type        = string
  default     = "us-central1"
}

variable "zone" {
  description = "GCP Zone"
  type        = string
  default     = "us-central1-f"
}

variable "machine_type" {
  description = "Compute Engine instance type"
  type        = string
 
}

variable "network_name" {
  description = "VPC Network Name"
  type        = string
  default     = "vpn-gcp-prod-vpc"
}

variable "subnet_cidr" {
  description = "Subnet CIDR block"
  type        = string
  default     = "10.200.1.0/24"
}

variable "admin_allowed_ips" {
  description = "Allowed IPv4 CIDRs for Admin Portal and API"
  type        = list(string)
  default     = ["112.135.74.31/32"]
}

variable "labels" {
  description = "Resource labels"
  type        = map(string)
  default     = {}
}
