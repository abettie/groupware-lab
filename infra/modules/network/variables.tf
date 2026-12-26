variable "name" {
  description = "resource の名前の prefix"
  type        = string
}

variable "vpc_cidr" {
  description = "VPC の CIDR。/16 を前提に、/24 の subnet に分ける"
  type        = string
}

variable "az_ids" {
  description = "subnet を置く AZ の ID。足すときは末尾に足す"
  type        = list(string)

  validation {
    condition     = length(distinct(var.az_ids)) >= 2 && !contains(var.az_ids, "apne1-az3")
    error_message = "AZ は 2 つ以上にし、CloudFront の VPC origin が対応していない apne1-az3 は使わない。"
  }
}
