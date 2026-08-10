import { CfnOutput, Duration, Stack, StackProps } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as efs from 'aws-cdk-lib/aws-efs';
import * as ecrAssets from 'aws-cdk-lib/aws-ecr-assets';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';
import { join } from 'path';

export class AdcpStack extends Stack {
  constructor(scope: Construct, id: string, props?: StackProps) {
    super(scope, id, props);

    // --- VPC, cluster, service-discovery ---
    const vpc = new ec2.Vpc(this, 'Vpc', { maxAzs: 2, natGateways: 1 });
    const cluster = new ecs.Cluster(this, 'Cluster', { vpc });
    // Internal DNS: seller.adcp.local, buyer.adcp.local, ollama.adcp.local
    cluster.addDefaultCloudMapNamespace({ name: 'adcp.local' });

    // --- EFS data volume (file-based dataStore: inventory, audit, buys) ---
    const efsSg = new ec2.SecurityGroup(this, 'EfsSg', { vpc });
    const fs = new efs.FileSystem(this, 'DataFs', {
      vpc,
      encrypted: true,
      performanceMode: efs.PerformanceMode.GENERAL_PURPOSE,
      throughputMode: efs.ThroughputMode.ELASTIC,
      securityGroup: efsSg,
    });
    const accessPoints: Record<string, efs.AccessPoint> = {};
    for (const name of ['buyer', 'seller', 'ollama']) {
      accessPoints[name] = new efs.AccessPoint(this, `${name}Ap`, {
        fileSystem: fs,
        path: `/${name}`,
        posixUser: { uid: '1000', gid: '1000' },
        createAcl: { ownerUid: '1000', ownerGid: '1000', permissions: '755' },
      });
    }

    // --- Security groups ---
    const albSg = new ec2.SecurityGroup(this, 'AlbSg', { vpc });
    albSg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), 'HTTP from internet');

    const buyerSg = new ec2.SecurityGroup(this, 'BuyerSg', { vpc });
    const sellerSg = new ec2.SecurityGroup(this, 'SellerSg', { vpc });
    const dashSg = new ec2.SecurityGroup(this, 'DashSg', { vpc });
    const ollamaSg = new ec2.SecurityGroup(this, 'OllamaSg', { vpc });

    // ALB -> services
    buyerSg.addIngressRule(albSg, ec2.Port.tcp(4000), 'ALB -> buyer');
    dashSg.addIngressRule(albSg, ec2.Port.tcp(5174), 'ALB -> dashboard');

    // buyer -> seller, buyer -> ollama
    sellerSg.addIngressRule(buyerSg, ec2.Port.tcp(4001), 'buyer -> seller');
    ollamaSg.addIngressRule(buyerSg, ec2.Port.tcp(11434), 'buyer -> ollama');

    // NFS mount access
    for (const sg of [buyerSg, sellerSg, ollamaSg]) {
      efsSg.addIngressRule(sg, ec2.Port.tcp(2049), 'EFS mount');
    }

    // --- SSM parameters (the only post-deploy config knobs) ---
    const llmProvider = new ssm.StringParameter(this, 'LlmProvider', {
      parameterName: '/adcp/LLM_PROVIDER',
      stringValue: 'ollama',
      description: 'adcp LLM provider: ollama | bedrock | openrouter',
    });
    const llmModel = new ssm.StringParameter(this, 'LlmModel', {
      parameterName: '/adcp/LLM_MODEL',
      stringValue: 'llama3.1',
      description: 'adcp LLM model id (ollama tag, Bedrock modelId, or openrouter model)',
    });
    const llmApiKey = new ssm.StringParameter(this, 'LlmApiKey', {
      parameterName: '/adcp/LLM_API_KEY',
      stringValue: '',
      type: ssm.ParameterType.SECURE_STRING,
      description: 'adcp LLM API key (empty for ollama/bedrock)',
    });

    // --- IAM: Bedrock access for the buyer task ---
    const buyerRole = new iam.Role(this, 'BuyerTaskRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
    });
    buyerRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'bedrock:InvokeModel',
          'bedrock:InvokeModelWithResponseStream',
          'bedrock:ListFoundationModels',
          'bedrock:GetInferenceProfile',
          'bedrock:GetCustomModel',
        ],
        resources: ['*'],
      }),
    );

    // --- Images ---
    const appImage = ecs.ContainerImage.fromAsset(join(__dirname, '../..'), {
      file: 'Dockerfile.prod',
      target: 'runtime',
      // Build once, reuse for all three app services.
    });
    const ollamaImage = ecs.ContainerImage.fromAsset(join(__dirname, '../../deploy/ollama'), {
      platform: ecrAssets.Platform.LINUX_AMD64,
    });

    const logging = (prefix: string) =>
      ecs.LogDrivers.awsLogs({ streamPrefix: `adcp-${prefix}` });

    const privateSubnets = { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS };

    // --- Seller ---
    const sellerTask = new ecs.FargateTaskDefinition(this, 'SellerTask', {
      cpu: 512,
      memoryLimitMiB: 1024,
      volumes: [
        {
          name: 'data',
          efsVolumeConfiguration: {
            fileSystemId: fs.fileSystemId,
            transitEncryption: 'ENABLED',
            authorizationConfig: {
              accessPointId: accessPoints.seller.accessPointId,
              iam: 'DISABLED',
            },
          },
        },
      ],
    });
    const sellerContainer = sellerTask.addContainer('Seller', {
      image: appImage,
      command: ['npm', 'run', 'start', '-w', 'seller-agent'],
      environment: {
        DATA_DIR: '/data',
        PORT: '4001',
        SELLER_NAME: 'Local Premium Media Seller',
        CATALOG_FILE: '/app/catalog/products.json',
        NODE_ENV: 'production',
      },
      logging: logging('seller'),
    });
    sellerContainer.addPortMappings({ containerPort: 4001 });
    sellerContainer.addMountPoints({ sourceVolume: 'data', containerPath: '/data', readOnly: false });

    new ecs.FargateService(this, 'SellerService', {
      cluster,
      taskDefinition: sellerTask,
      desiredCount: 1,
      securityGroups: [sellerSg],
      vpcSubnets: privateSubnets,
      cloudMapOptions: { name: 'seller', containerPort: 4001 },
      healthCheckGracePeriod: Duration.seconds(60),
    });

    // --- Buyer ---
    const buyerTask = new ecs.FargateTaskDefinition(this, 'BuyerTask', {
      cpu: 512,
      memoryLimitMiB: 1024,
      taskRole: buyerRole,
      volumes: [
        {
          name: 'data',
          efsVolumeConfiguration: {
            fileSystemId: fs.fileSystemId,
            transitEncryption: 'ENABLED',
            authorizationConfig: {
              accessPointId: accessPoints.buyer.accessPointId,
              iam: 'DISABLED',
            },
          },
        },
      ],
    });
    buyerTask.executionRole?.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ['ssm:GetParameter', 'ssm:GetParameters', 'kms:Decrypt'],
        resources: ['*'],
      }),
    );
    const buyerContainer = buyerTask.addContainer('Buyer', {
      image: appImage,
      command: ['npm', 'run', 'start', '-w', 'buyer-agent'],
      environment: {
        DATA_DIR: '/data',
        PORT: '4000',
        SELLER_URLS: 'http://seller.adcp.local:4001',
        LLM_API_URL: 'http://ollama.adcp.local:11434',
        LLM_PROVIDER: llmProvider.stringValue,
        LLM_MODEL: llmModel.stringValue,
        NODE_ENV: 'production',
      },
      secrets: {
        LLM_API_KEY: ecs.Secret.fromSsmParameter(llmApiKey),
      },
      logging: logging('buyer'),
    });
    buyerContainer.addPortMappings({ containerPort: 4000 });
    buyerContainer.addMountPoints({ sourceVolume: 'data', containerPath: '/data', readOnly: false });

    const buyerService = new ecs.FargateService(this, 'BuyerService', {
      cluster,
      taskDefinition: buyerTask,
      desiredCount: 1,
      securityGroups: [buyerSg],
      vpcSubnets: privateSubnets,
      cloudMapOptions: { name: 'buyer', containerPort: 4000 },
      healthCheckGracePeriod: Duration.seconds(60),
    });

    // --- Dashboard ---
    const dashTask = new ecs.FargateTaskDefinition(this, 'DashTask', {
      cpu: 256,
      memoryLimitMiB: 512,
    });
    const dashContainer = dashTask.addContainer('Dashboard', {
      image: appImage,
      command: ['npm', 'run', 'start', '-w', 'dashboard'],
      environment: {
        DASHBOARD_PORT: '5174',
        NODE_ENV: 'production',
      },
      logging: logging('dashboard'),
    });
    dashContainer.addPortMappings({ containerPort: 5174 });

    const dashService = new ecs.FargateService(this, 'DashService', {
      cluster,
      taskDefinition: dashTask,
      desiredCount: 1,
      securityGroups: [dashSg],
      vpcSubnets: privateSubnets,
      healthCheckGracePeriod: Duration.seconds(60),
    });

    // --- Ollama (LLM serving; weights persist on EFS) ---
    const ollamaTask = new ecs.FargateTaskDefinition(this, 'OllamaTask', {
      cpu: 2048,
      memoryLimitMiB: 8192,
      volumes: [
        {
          name: 'models',
          efsVolumeConfiguration: {
            fileSystemId: fs.fileSystemId,
            transitEncryption: 'ENABLED',
            authorizationConfig: {
              accessPointId: accessPoints.ollama.accessPointId,
              iam: 'DISABLED',
            },
          },
        },
      ],
    });
    const ollamaContainer = ollamaTask.addContainer('Ollama', {
      image: ollamaImage,
      environment: {
        LLM_MODEL: llmModel.stringValue,
        OLLAMA_HOST: '0.0.0.0',
      },
      logging: logging('ollama'),
    });
    ollamaContainer.addPortMappings({ containerPort: 11434 });
    ollamaContainer.addMountPoints({ sourceVolume: 'models', containerPath: '/root/.ollama', readOnly: false });

    new ecs.FargateService(this, 'OllamaService', {
      cluster,
      taskDefinition: ollamaTask,
      desiredCount: 1,
      securityGroups: [ollamaSg],
      vpcSubnets: privateSubnets,
      cloudMapOptions: { name: 'ollama', containerPort: 11434 },
      healthCheckGracePeriod: Duration.seconds(300),
    });

    // --- ALB: dashboard is default target; /campaigns, /traces, /sellers, /audit,
    //     /register, /reset, /health, /.well-known go to the buyer agent ---
    const alb = new elbv2.ApplicationLoadBalancer(this, 'Alb', {
      vpc,
      internetFacing: true,
      securityGroup: albSg,
    });
    const listener = alb.addListener('HttpListener', { port: 80 });

    const dashTg = new elbv2.ApplicationTargetGroup(this, 'DashTg', {
      vpc,
      port: 5174,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targetType: elbv2.TargetType.IP,
      healthCheck: { path: '/', healthyHttpCodes: '200' },
    });
    dashTg.addTarget(dashService);

    const buyerTg = new elbv2.ApplicationTargetGroup(this, 'BuyerTg', {
      vpc,
      port: 4000,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targetType: elbv2.TargetType.IP,
      healthCheck: { path: '/health', healthyHttpCodes: '200' },
    });
    buyerTg.addTarget(buyerService);

    listener.addAction('DefaultToDashboard', {
      action: elbv2.ListenerAction.forward([dashTg]),
    });
    listener.addAction('BuyerRoutes', {
      priority: 10,
      conditions: [
        elbv2.ListenerCondition.pathPatterns([
          '/campaigns/*',
          '/traces/*',
          '/sellers*',
          '/audit*',
          '/register*',
          '/reset*',
          '/health*',
          '/.well-known/*',
        ]),
      ],
      action: elbv2.ListenerAction.forward([buyerTg]),
    });

    // --- Outputs ---
    new CfnOutput(this, 'AlbUrl', { value: `http://${alb.loadBalancerDnsName}` });
    new CfnOutput(this, 'BuyerHealth', {
      value: `http://${alb.loadBalancerDnsName}/health`,
    });
    new CfnOutput(this, 'SellerDns', { value: 'http://seller.adcp.local:4001' });
    new CfnOutput(this, 'OllamaDns', { value: 'http://ollama.adcp.local:11434' });
    new CfnOutput(this, 'EfsId', { value: fs.fileSystemId });
    new CfnOutput(this, 'BedrockModel', {
      value: 'anthropic.claude-3-5-haiku-20241022-v1:0 (set via /adcp/LLM_MODEL)',
    });
    new CfnOutput(this, 'LlmProviderParam', { value: llmProvider.parameterArn });
    new CfnOutput(this, 'LlmModelParam', { value: llmModel.parameterArn });
  }
}
