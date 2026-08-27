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

locals {
  cloudflare_ipv4_cidrs = [
    "173.245.48.0/20",
    "103.21.244.0/22",
    "103.22.200.0/22",
    "103.31.4.0/22",
    "141.101.64.0/18",
    "108.162.192.0/18",
    "190.93.240.0/20",
    "188.114.96.0/20",
    "197.234.240.0/22",
    "198.41.128.0/17",
    "162.158.0.0/15",
    "104.16.0.0/13",
    "104.24.0.0/14",
    "172.64.0.0/13",
    "131.0.72.0/22"
  ]
}

# 3. Firewall Rules
# 3.1. Admin Web Portal & Backend API (Cloudflare Proxied HTTP + Admin IPs)
resource "google_compute_firewall" "allow_web_portal_admin" {
  name    = "allow-web-portal-${var.region}"
  network = google_compute_network.vpn_network.name
  project = var.project_id

  allow {
    protocol = "tcp"
    ports    = ["80", "4000"]
  }

  source_ranges = distinct(concat(local.cloudflare_ipv4_cidrs, var.admin_allowed_ips))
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

  lifecycle {
    ignore_changes = [
      metadata_startup_script,
      metadata["ssh-keys"],
      boot_disk[0].initialize_params[0].image
    ]
  }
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
      "echo 'Waiting for cloud-init to finish installing Docker and system packages...'",
      "while [ ! -f /var/log/cloud-init-done ]; do echo 'Still waiting for cloud-init...'; sleep 5; done",
      "echo 'Cloud-init finished. Deploying Telecom VPN Portal...'",
      "sudo mkdir -p /opt/telecom-vpn-portal /var/backups/postgres",
      "sudo tar -xzf /tmp/portal.tar.gz -C /opt/telecom-vpn-portal",
      "sudo chmod -R 755 /opt/telecom-vpn-portal",
      "cd /opt/telecom-vpn-portal",
      "sudo docker compose up -d --build",
      "printf '[Unit]\\nDescription=Telecom VPN Portal & PostgreSQL Persistence\\nRequires=docker.service\\nAfter=docker.service network.target\\n\\n[Service]\\nType=oneshot\\nRemainAfterExit=yes\\nWorkingDirectory=/opt/telecom-vpn-portal\\nExecStart=/usr/bin/docker compose up -d\\nExecStop=/usr/bin/docker compose stop\\nTimeoutStartSec=0\\n\\n[Install]\\nWantedBy=multi-user.target\\n' | sudo tee /etc/systemd/system/telecom-portal.service > /dev/null",
      "sudo systemctl daemon-reload",
      "sudo systemctl enable telecom-portal.service",
      "printf '#!/usr/bin/env bash\\nmkdir -p /var/backups/postgres\\ndocker exec telecom_vpn_postgres pg_dump -U postgres_admin vpndb | gzip > /var/backups/postgres/vpndb_$(date +%%Y%%m%%d_%%H%%M%%S).sql.gz 2>/dev/null || true\\nfind /var/backups/postgres -name \"*.sql.gz\" -mtime +7 -delete || true\\n' | sudo tee /opt/telecom-vpn-portal/backup_db.sh > /dev/null",
      "sudo chmod +x /opt/telecom-vpn-portal/backup_db.sh",
      "(sudo crontab -l 2>/dev/null | grep -v 'backup_db.sh'; echo '0 */6 * * * /opt/telecom-vpn-portal/backup_db.sh') | sudo crontab -",
      "sudo systemctl restart telecom-portal vpn-edge-daemon xray || true"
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

