locals {
  public_ip = oci_core_instance.proxy.public_ip
  hostname  = var.domain != "" ? var.domain : "${replace(local.public_ip, ".", "-")}.sslip.io"
}

output "public_ip" {
  value = local.public_ip
}

output "proxy_url" {
  description = "Put this in web/.env as NEXT_PUBLIC_PROXY_URL (the accounts API is on the same address)"
  value       = "https://${local.hostname}"
}

output "health_check" {
  value = "https://${local.hostname}/healthz"
}

output "ssh" {
  value = "ssh ubuntu@${local.public_ip}"
}

output "oauth_redirect_uris" {
  description = "Register these as the redirect URIs of your Google OAuth client and Discord application"
  value = {
    google  = "https://${local.hostname}/api/auth/google/callback"
    discord = "https://${local.hostname}/api/auth/discord/callback"
  }
}

output "sign_in_providers" {
  description = "Sign-in methods the accounts API will offer (both client ID and secret set)"
  value = nonsensitive(compact([
    var.google_client_id != "" && var.google_client_secret != "" ? "google" : "",
    var.discord_client_id != "" && var.discord_client_secret != "" ? "discord" : "",
  ]))
}
