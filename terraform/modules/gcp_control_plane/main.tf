# ==============================================================================
# GCP Terraform Module: Single All-in-One VPN & Web Portal VM with Dedicated Static IP
# ==============================================================================

terraform {
  required_version = ">= 1.5.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
    tls = {
      source  = "hashicorp/tls"
      version = "~> 4.0"
    }
    null = {
      source  = "hashicorp/null"
      version = "~> 3.0"
    }
  }
}

# SSH Key for Terraform Provisioners
resource "tls_private_key" "vm_ssh_key" {
  algorithm = "RSA"
  rsa_bits  = 4096
}

# 1. Custom VPC & Subnetwork
resource "google_compute_network" "vpn_network" {
  name                    = var.network_name
  auto_create_subnetworks = false
  project                 = var.project_id
}

resource "google_compute_subnetwork" "vpn_subnetwork" {
  name          = "${var.network_name}-subnet-${var.region}"
  ip_cidr_range = var.subnet_cidr
  region        = var.region
  network       = google_compute_network.vpn_network.id
  project       = var.project_id
}

# 2. Dedicated Static External Public IP Address
resource "google_compute_address" "portal_static_ip" {
  name         = "web-portal-static-ip-${var.region}"
  region       = var.region
  project      = var.project_id
  address_type = "EXTERNAL"
}

# 3. Firewall Rules
# 3.1. Admin Web Portal & Backend API (Restricted ONLY to Whitelisted Admin IPs)
resource "google_compute_firewall" "allow_web_portal_admin" {
  name    = "allow-web-portal-${var.region}"
  network = google_compute_network.vpn_network.name
  project = var.project_id

  allow {
    protocol = "tcp"
    ports    = ["80", "4000"]
  }

  source_ranges = var.admin_allowed_ips
  target_tags   = ["web-portal-server"]
}

# 3.2. Public VPN Client Tunnels (Open to 0.0.0.0/0 for Dialog, Mobitel, Airtel, Hutch Users)
resource "google_compute_firewall" "allow_vpn_clients_public" {
  name    = "allow-vpn-clients-public"
  network = google_compute_network.vpn_network.name
  project = var.project_id

  allow {
    protocol = "tcp"
    ports    = ["443"]
  }

  allow {
    protocol = "udp"
    ports    = ["51820"]
  }

  source_ranges = ["0.0.0.0/0"]
  target_tags   = ["web-portal-server"]
}

# 3.3. SSH Access (Admin IPs + GCP IAP)
resource "google_compute_firewall" "allow_admin_ssh" {
  name    = "allow-admin-ssh-iap"
  network = google_compute_network.vpn_network.name
  project = var.project_id

  allow {
    protocol = "tcp"
    ports    = ["22"]
  }

  source_ranges = distinct(concat(var.admin_allowed_ips, ["35.235.240.0/20"]))
  target_tags   = ["web-portal-server"]
}

# 4. Compute Engine Instance for All-in-One Web Portal & VPN Server
resource "google_compute_instance" "portal_node" {
  name         = "web-portal-gcp-${var.zone}"
  machine_type = var.machine_type
  zone         = var.zone
  allow_stopping_for_update = true
  project      = var.project_id

  tags = ["web-portal-server"]

  boot_disk {
    initialize_params {
      image = "ubuntu-os-cloud/ubuntu-2204-lts"
      size  = 30
      type  = "pd-ssd"
    }
  }

  network_interface {
    network    = google_compute_network.vpn_network.id
    subnetwork = google_compute_subnetwork.vpn_subnetwork.id

    access_config {
      nat_ip = google_compute_address.portal_static_ip.address
    }
  }

  metadata_startup_script = file("${path.module}/scripts/cloud-init.sh")

  metadata = {
    ssh-keys = "ubuntu:${tls_private_key.vm_ssh_key.public_key_openssh}"
  }

  labels = var.labels
}

# Package and Upload Application Code via SSH
resource "null_resource" "deploy_portal" {
  depends_on = [google_compute_instance.portal_node]

  triggers = {
    always_run = "${timestamp()}"
  }

  provisioner "local-exec" {
    command = "tar -czf ${path.module}/portal.tar.gz -C ${path.module}/../../.. backend database web-portal vault docker-compose.yml"
  }

  provisioner "file" {
    source      = "${path.module}/portal.tar.gz"
    destination = "/tmp/portal.tar.gz"

    connection {
      type        = "ssh"
      user        = "ubuntu"
      private_key = tls_private_key.vm_ssh_key.private_key_pem
      host        = google_compute_instance.portal_node.network_interface.0.access_config.0.nat_ip
      timeout     = "5m"
    }
  }

  provisioner "remote-exec" {
    inline = [
      "while [ ! -f /var/log/cloud-init-done ]; do sleep 5; echo 'Waiting for cloud-init to finish...'; done",
      "sudo mkdir -p /opt/telecom-vpn-portal",
      "sudo tar -xzf /tmp/portal.tar.gz -C /opt/telecom-vpn-portal",
      "sudo chmod -R 755 /opt/telecom-vpn-portal",
      "cd /opt/telecom-vpn-portal",
      "sudo docker compose up -d --build"
    ]

    connection {
      type        = "ssh"
      user        = "ubuntu"
      private_key = tls_private_key.vm_ssh_key.private_key_pem
      host        = google_compute_instance.portal_node.network_interface.0.access_config.0.nat_ip
      timeout     = "5m"
    }
  }
}

