# FDE 企业私有化部署与运维手册 (Deployment & Ops Runbook)

## 1. 容器化与 Kubernetes 部署
```bash
docker build -t edge-device-ops-copilot:latest .
kubectl apply -f k8s/deployment.yaml
```

## 2. 回归验证
```bash
python -m pytest -q tests/
```
包含 21 项单元测试与 4 项子测试，覆盖告警检索、按日汇总与整改工单生成。
