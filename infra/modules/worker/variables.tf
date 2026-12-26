variable "name" {
  description = "role、service などの名前の先頭に使う"
  type        = string
}

variable "image" {
  type = string
}

variable "environment" {
  description = "コンテナに渡す環境変数。秘密情報は入れない。"
  type        = map(string)
}

variable "cluster_arn" {
  type = string
}

variable "task_policy_arn" {
  description = "task role に付ける policy(modules/permissions の worker)"
  type        = string
}

variable "subnet_ids" {
  type = list(string)
}

variable "security_group_ids" {
  description = "受信の規則のない security group にする"
  type        = list(string)
}

variable "assign_public_ip" {
  type    = bool
  default = false
}

variable "cpu_architecture" {
  type = string

  validation {
    condition     = contains(["X86_64", "ARM64"], var.cpu_architecture)
    error_message = "cpu_architecture は X86_64 か ARM64。"
  }
}

variable "cpu" {
  type = number
}

variable "memory" {
  type = number
}

variable "desired_count" {
  type = number
}

variable "log_retention_days" {
  type = number
}
