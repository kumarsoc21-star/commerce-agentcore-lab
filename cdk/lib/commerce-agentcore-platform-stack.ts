import * as cdk from 'aws-cdk-lib';
import * as bedrock from 'aws-cdk-lib/aws-bedrock';
import * as bedrockagentcore from 'aws-cdk-lib/aws-bedrockagentcore';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as triggers from 'aws-cdk-lib/triggers';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3assets from 'aws-cdk-lib/aws-s3-assets';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as s3vectors from 'aws-cdk-lib/aws-s3vectors';
import { Construct } from 'constructs';
import * as fs from 'fs';
import * as path from 'path';

export class CommerceAgentcorePlatformStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const prefix = 'commerce-agentcore';
    const region = cdk.Stack.of(this).region;
    const account = cdk.Stack.of(this).account;
    const embedModelArn = `arn:aws:bedrock:${region}::foundation-model/amazon.titan-embed-text-v2:0`;
    const foundationModel = 'us.anthropic.claude-haiku-4-5-20251001-v1:0';
    const inferenceProfileArn = `arn:aws:bedrock:${region}:${account}:inference-profile/${foundationModel}`;
    const foundationModelId = 'anthropic.claude-haiku-4-5-20251001-v1:0';
    const foundationModelArns = [
      `arn:aws:bedrock:us-east-1::foundation-model/${foundationModelId}`,
      `arn:aws:bedrock:us-east-2::foundation-model/${foundationModelId}`,
      `arn:aws:bedrock:us-west-2::foundation-model/${foundationModelId}`,
    ];

    const ragPrefix = `${prefix}-core`;
    const guidesAssetPath = path.join(__dirname, '../../converse-content/store-guides');
    const lambdaAsset = path.join(__dirname, '../lambda');
    const runtimePath = path.join(__dirname, '../../runtime');
    const gatewayToolSchema = JSON.parse(
      fs.readFileSync(path.join(lambdaAsset, 'gateway_tools_schema.json'), 'utf8'),
    );

    const policyDocsBucket = new s3.Bucket(this, 'AgentcorePolicyDocsBucket', {
      bucketName: `${ragPrefix}-policy-docs-${account}`,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
    });

    const vectorBucketName = `${ragPrefix}-vector-store-${account}`;
    const vectorIndexName = `${ragPrefix}-policy-index`;

    const vectorBucket = new s3vectors.CfnVectorBucket(this, 'AgentcoreVectorBucket', {
      vectorBucketName,
    });
    vectorBucket.applyRemovalPolicy(cdk.RemovalPolicy.DESTROY);

    const vectorIndex = new s3vectors.CfnIndex(this, 'AgentcoreVectorIndex', {
      vectorBucketName,
      indexName: vectorIndexName,
      dimension: 1024,
      distanceMetric: 'cosine',
      dataType: 'float32',
      metadataConfiguration: {
        nonFilterableMetadataKeys: ['AMAZON_BEDROCK_TEXT_CHUNK', 'AMAZON_BEDROCK_METADATA'],
      },
    });
    vectorIndex.addDependency(vectorBucket);
    vectorIndex.applyRemovalPolicy(cdk.RemovalPolicy.DESTROY);

    const kbRole = new iam.Role(this, 'AgentcoreKnowledgeBaseRole', {
      roleName: `${ragPrefix}-kb-role`,
      assumedBy: new iam.ServicePrincipal('bedrock.amazonaws.com'),
      description: 'Bedrock Knowledge Base role for commerce-agentcore-lab',
    });
    kbRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject', 's3:ListBucket'],
        resources: [policyDocsBucket.bucketArn, `${policyDocsBucket.bucketArn}/*`],
      }),
    );
    kbRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3vectors:*'],
        resources: [`arn:aws:s3vectors:${region}:${account}:bucket/*`],
      }),
    );
    kbRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel'],
        resources: [embedModelArn],
      }),
    );

    const knowledgeBase = new bedrock.CfnKnowledgeBase(this, 'AgentcoreKnowledgeBase', {
      name: `${ragPrefix}-kb`,
      description: 'Policy guides for commerce-agentcore-lab (S3 Vectors)',
      roleArn: kbRole.roleArn,
      knowledgeBaseConfiguration: {
        type: 'VECTOR',
        vectorKnowledgeBaseConfiguration: {
          embeddingModelArn: embedModelArn,
          embeddingModelConfiguration: {
            bedrockEmbeddingModelConfiguration: { dimensions: 1024 },
          },
        },
      },
      storageConfiguration: {
        type: 'S3_VECTORS',
        s3VectorsConfiguration: { indexArn: vectorIndex.attrIndexArn },
      },
    });
    knowledgeBase.node.addDependency(kbRole);
    knowledgeBase.addDependency(vectorIndex);

    const dataSource = new bedrock.CfnDataSource(this, 'AgentcorePolicyDataSource', {
      name: `${ragPrefix}-policy-source`,
      knowledgeBaseId: knowledgeBase.attrKnowledgeBaseId,
      dataSourceConfiguration: {
        type: 'S3',
        s3Configuration: {
          bucketArn: policyDocsBucket.bucketArn,
          inclusionPrefixes: ['store-guides/'],
        },
      },
      vectorIngestionConfiguration: {
        chunkingConfiguration: {
          chunkingStrategy: 'FIXED_SIZE',
          fixedSizeChunkingConfiguration: { maxTokens: 512, overlapPercentage: 20 },
        },
      },
    });

    const ingestionFn = new lambda.Function(this, 'AgentcoreIngestionFn', {
      functionName: `${ragPrefix}-start-ingestion`,
      description: 'Starts Bedrock KB ingestion after policy docs upload',
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: 'start_ingestion.lambda_handler',
      code: lambda.Code.fromAsset(lambdaAsset),
      memorySize: 128,
      timeout: cdk.Duration.seconds(30),
      environment: {
        KNOWLEDGE_BASE_ID: knowledgeBase.attrKnowledgeBaseId,
        DATA_SOURCE_ID: dataSource.attrDataSourceId,
      },
    });
    ingestionFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:StartIngestionJob', 'bedrock:GetIngestionJob', 'bedrock:ListIngestionJobs'],
        resources: [knowledgeBase.attrKnowledgeBaseArn],
      }),
    );

    const guidesUpload = new s3deploy.BucketDeployment(this, 'AgentcoreGuidesUpload', {
      sources: [s3deploy.Source.asset(guidesAssetPath)],
      destinationBucket: policyDocsBucket,
      destinationKeyPrefix: 'store-guides/',
      prune: true,
    });
    ingestionFn.addEnvironment('GUIDES_FINGERPRINT', cdk.FileSystem.fingerprint(guidesAssetPath));
    new triggers.Trigger(this, 'AgentcoreIngestionTrigger', {
      handler: ingestionFn,
      executeOnHandlerChange: true,
      executeAfter: [guidesUpload],
    });

    const catalogTable = new dynamodb.Table(this, 'AgentcoreCatalogTable', {
      tableName: 'agentcore-devscraft-catalog',
      partitionKey: { name: 'itemSku', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    catalogTable.addGlobalSecondaryIndex({
      indexName: 'dept-price-index',
      partitionKey: { name: 'deptKey', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'unitPrice', type: dynamodb.AttributeType.NUMBER },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    const cartTable = new dynamodb.Table(this, 'AgentcoreCartTable', {
      tableName: 'agentcore-devscraft-cart',
      partitionKey: { name: 'shopperId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'itemSku', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const casesTable = new dynamodb.Table(this, 'AgentcoreCasesTable', {
      tableName: 'agentcore-devscraft-tickets',
      partitionKey: { name: 'shopperId', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'supportTicketRef', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const bootstrapFn = new lambda.Function(this, 'AgentcoreBootstrapFn', {
      functionName: 'commerce-agentcore-bootstrap',
      description: 'Seeds agentcore-devscraft-catalog on deploy',
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: 'bootstrap_catalog.lambda_handler',
      code: lambda.Code.fromAsset(lambdaAsset),
      memorySize: 256,
      timeout: cdk.Duration.minutes(2),
      environment: { CATALOG_TABLE: catalogTable.tableName },
    });
    catalogTable.grantReadWriteData(bootstrapFn);
    new triggers.Trigger(this, 'AgentcoreCatalogSeedTrigger', {
      handler: bootstrapFn,
      executeOnHandlerChange: true,
    });

    const gatewayToolsFn = new lambda.Function(this, 'AgentcoreGatewayToolsFn', {
      functionName: 'commerce-agentcore-gateway-tools',
      description: 'AgentCore Gateway MCP Lambda target for Devscraft tools',
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: 'gateway_tools_handler.lambda_handler',
      code: lambda.Code.fromAsset(lambdaAsset),
      memorySize: 512,
      timeout: cdk.Duration.seconds(30),
      environment: {
        CATALOG_TABLE: catalogTable.tableName,
        CART_TABLE: cartTable.tableName,
        CASES_TABLE: casesTable.tableName,
        KNOWLEDGE_BASE_ID: knowledgeBase.attrKnowledgeBaseId,
      },
    });
    catalogTable.grantReadData(gatewayToolsFn);
    cartTable.grantReadWriteData(gatewayToolsFn);
    casesTable.grantReadWriteData(gatewayToolsFn);
    gatewayToolsFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:Retrieve'],
        resources: [knowledgeBase.attrKnowledgeBaseArn],
      }),
    );

    const memoryRole = new iam.Role(this, 'AgentcoreMemoryRole', {
      roleName: `${ragPrefix}-memory-role`,
      assumedBy: new iam.ServicePrincipal('bedrock-agentcore.amazonaws.com'),
      description: 'Execution role for AgentCore Memory',
    });
    memoryRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
        resources: [inferenceProfileArn, ...foundationModelArns],
      }),
    );

    const memory = new bedrockagentcore.CfnMemory(this, 'AgentcoreShopperMemory', {
      name: 'commerce_agentcore_shopper_memory',
      description: 'Short-term Devscraft shopper session memory',
      eventExpiryDuration: 7,
      memoryExecutionRoleArn: memoryRole.roleArn,
      indexedKeys: [
        { key: 'shopperRef', type: 'STRING' },
        { key: 'sessionId', type: 'STRING' },
      ],
    });

    const gatewayRole = new iam.Role(this, 'AgentcoreGatewayRole', {
      roleName: `${ragPrefix}-gateway-role`,
      assumedBy: new iam.ServicePrincipal('bedrock-agentcore.amazonaws.com'),
      description: 'Execution role for AgentCore Gateway',
    });
    gatewayToolsFn.grantInvoke(gatewayRole);

    const authPool = new cognito.UserPool(this, 'AgentcoreGatewayAuthPool', {
      userPoolName: `${prefix}-gateway-auth`,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const resourceServer = authPool.addResourceServer('GatewayResourceServer', {
      identifier: 'commerce-gateway',
      scopes: [{ scopeName: 'tools', scopeDescription: 'Invoke commerce gateway tools' }],
    });
    const gatewayClient = authPool.addClient('GatewayM2MClient', {
      userPoolClientName: `${prefix}-gateway-client`,
      generateSecret: true,
      oAuth: {
        flows: { clientCredentials: true },
        scopes: [cognito.OAuthScope.resourceServer(resourceServer, { scopeName: 'tools', scopeDescription: 'Invoke commerce gateway tools' })],
      },
    });
    const domainPrefix = `${prefix}-gw-${account}`.slice(0, 63).replace(/[^a-z0-9-]/g, '');
    const authDomain = authPool.addDomain('GatewayAuthDomain', {
      cognitoDomain: { domainPrefix },
    });
    const tokenUrl = `https://${authDomain.domainName}.auth.${region}.amazoncognito.com/oauth2/token`;
    const discoveryUrl = `https://cognito-idp.${region}.amazonaws.com/${authPool.userPoolId}/.well-known/openid-configuration`;

    const gateway = new bedrockagentcore.CfnGateway(this, 'AgentcoreCommerceGateway', {
      name: 'commerce-agentcore-tools-gateway',
      description: 'MCP gateway for Devscraft catalog, cart, policy, and support tools',
      roleArn: gatewayRole.roleArn,
      authorizerType: 'CUSTOM_JWT',
      protocolType: 'MCP',
      authorizerConfiguration: {
        customJwtAuthorizer: {
          discoveryUrl,
          allowedClients: [gatewayClient.userPoolClientId],
        },
      },
      protocolConfiguration: {
        mcp: {
          searchType: 'SEMANTIC',
          instructions: 'Devscraft commerce tools for catalog search, cart, policies, and support tickets.',
        },
      },
    });

    const gatewayTarget = new bedrockagentcore.CfnGatewayTarget(this, 'AgentcoreCommerceGatewayTarget', {
      name: 'DevscraftCommerceTools',
      description: 'Lambda MCP tools for Devscraft gift store',
      gatewayIdentifier: gateway.attrGatewayIdentifier,
      targetConfiguration: {
        mcp: {
          lambda: {
            lambdaArn: gatewayToolsFn.functionArn,
            toolSchema: { inlinePayload: gatewayToolSchema },
          },
        },
      },
      credentialProviderConfigurations: [{ credentialProviderType: 'GATEWAY_IAM_ROLE' }],
    });
    gatewayTarget.addDependency(gateway);

    gatewayToolsFn.addPermission('AllowAgentcoreGatewayInvoke', {
      principal: new iam.ServicePrincipal('bedrock-agentcore.amazonaws.com'),
      action: 'lambda:InvokeFunction',
      sourceArn: gateway.attrGatewayArn,
    });

    const runtimeRole = new iam.Role(this, 'AgentcoreRuntimeRole', {
      roleName: `${ragPrefix}-runtime-role`,
      assumedBy: new iam.ServicePrincipal('bedrock-agentcore.amazonaws.com'),
      description: 'Execution role for Devscraft AgentCore Runtime',
    });
    runtimeRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'bedrock:InvokeModel',
          'bedrock:InvokeModelWithResponseStream',
          'bedrock:GetInferenceProfile',
          'bedrock:GetFoundationModel',
        ],
        resources: [inferenceProfileArn, ...foundationModelArns],
      }),
    );
    runtimeRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'bedrock-agentcore:InvokeGateway',
          'bedrock-agentcore:InvokeGatewayTarget',
          'bedrock-agentcore:GetGateway',
          'bedrock-agentcore:ListGatewayTargets',
        ],
        resources: [gateway.attrGatewayArn, `${gateway.attrGatewayArn}/*`],
      }),
    );
    runtimeRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'bedrock-agentcore:CreateEvent',
          'bedrock-agentcore:ListEvents',
          'bedrock-agentcore:GetMemory',
        ],
        resources: [memory.attrMemoryArn, `${memory.attrMemoryArn}/*`],
      }),
    );
    runtimeRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['bedrock-agentcore-control:CreateEvent', 'bedrock-agentcore-control:ListEvents'],
        resources: ['*'],
      }),
    );

    const runtimeCodeAsset = new s3assets.Asset(this, 'AgentcoreRuntimeCodeAsset', {
      path: runtimePath,
      bundling: {
        image: cdk.DockerImage.fromRegistry('public.ecr.aws/sam/build-python3.12:latest'),
        platform: 'linux/arm64',
        command: [
          'bash',
          '-c',
          'pip install -r requirements.txt -t /asset-output && cp -au *.py /asset-output/',
        ],
        local: {
          tryBundle(outputDir: string) {
            const { execSync } = require('child_process');
            execSync(
              [
                'python3 -m pip install -r requirements.txt -t',
                outputDir,
                '--platform manylinux2014_aarch64',
                '--python-version 3.12',
                '--implementation cp',
                '--only-binary=:all:',
              ].join(' '),
              { cwd: runtimePath, stdio: 'inherit' },
            );
            execSync(`cp ${runtimePath}/*.py ${outputDir}/`);
            return true;
          },
        },
      },
    });
    runtimeRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject'],
        resources: [runtimeCodeAsset.bucket.arnForObjects('*')],
      }),
    );

    const runtime = new bedrockagentcore.CfnRuntime(this, 'AgentcoreCommerceRuntime', {
      agentRuntimeName: 'commerce_agentcore_devscraft_assistant',
      description: 'Devscraft assistant on AgentCore Runtime with Gateway tools and Memory',
      roleArn: runtimeRole.roleArn,
      networkConfiguration: { networkMode: 'PUBLIC' },
      agentRuntimeArtifact: {
        codeConfiguration: {
          code: {
            s3: {
              bucket: runtimeCodeAsset.s3BucketName,
              prefix: runtimeCodeAsset.s3ObjectKey,
            },
          },
          entryPoint: ['agent_entry.py'],
          runtime: 'PYTHON_3_12',
        },
      },
      environmentVariables: {
        GEN_MODEL_ID: foundationModel,
        KNOWLEDGE_BASE_ID: knowledgeBase.attrKnowledgeBaseId,
        MEMORY_ID: memory.attrMemoryId,
        GATEWAY_URL: gateway.attrGatewayUrl,
        GATEWAY_TARGET_PREFIX: 'DevscraftCommerceTools___',
        GATEWAY_CLIENT_ID: gatewayClient.userPoolClientId,
        GATEWAY_CLIENT_SECRET: gatewayClient.userPoolClientSecret.unsafeUnwrap(),
        COGNITO_TOKEN_URL: tokenUrl,
        COGNITO_SCOPE: 'commerce-gateway/tools',
        AWS_REGION: region,
      },
    });
    runtime.addDependency(gatewayTarget);
    runtime.node.addDependency(memory);

    const proxyFn = new lambda.Function(this, 'AgentcoreProxyFn', {
      functionName: 'commerce-agentcore-proxy',
      description: 'HTTP API proxy - InvokeAgentRuntime for /chat',
      runtime: lambda.Runtime.PYTHON_3_12,
      handler: 'runtime_proxy_handler.lambda_handler',
      code: lambda.Code.fromAsset(lambdaAsset),
      memorySize: 512,
      timeout: cdk.Duration.seconds(90),
      environment: {
        RUNTIME_ARN: runtime.attrAgentRuntimeArn,
        RUNTIME_QUALIFIER: 'DEFAULT',
        MEMORY_ID: memory.attrMemoryId,
        GATEWAY_ID: gateway.attrGatewayIdentifier,
        KNOWLEDGE_BASE_ID: knowledgeBase.attrKnowledgeBaseId,
        CATALOG_TABLE: catalogTable.tableName,
        CART_TABLE: cartTable.tableName,
        CASES_TABLE: casesTable.tableName,
      },
    });
    proxyFn.node.addDependency(runtime);
    catalogTable.grantReadData(proxyFn);
    cartTable.grantReadWriteData(proxyFn);
    casesTable.grantReadWriteData(proxyFn);
    proxyFn.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['bedrock-agentcore:InvokeAgentRuntime'],
        resources: [runtime.attrAgentRuntimeArn, `${runtime.attrAgentRuntimeArn}/*`],
      }),
    );

    const corsPreflight: apigwv2.CorsPreflightOptions = {
      allowHeaders: ['Content-Type'],
      allowMethods: [
        apigwv2.CorsHttpMethod.GET,
        apigwv2.CorsHttpMethod.POST,
        apigwv2.CorsHttpMethod.OPTIONS,
      ],
      allowOrigins: ['*'],
    };

    const httpApi = new apigwv2.HttpApi(this, 'CommerceAgentcoreHttpApi', {
      apiName: 'CommerceAgentcoreApi',
      description: 'HTTP API for commerce-agentcore-lab (Runtime + Gateway + Memory)',
      corsPreflight,
    });

    const proxyIntegration = new integrations.HttpLambdaIntegration('AgentcoreProxyIntegration', proxyFn);
    httpApi.addRoutes({ path: '/health', methods: [apigwv2.HttpMethod.GET], integration: proxyIntegration });
    httpApi.addRoutes({ path: '/chat', methods: [apigwv2.HttpMethod.POST], integration: proxyIntegration });
    httpApi.addRoutes({ path: '/cart', methods: [apigwv2.HttpMethod.GET], integration: proxyIntegration });
    httpApi.addRoutes({ path: '/cart/place', methods: [apigwv2.HttpMethod.POST], integration: proxyIntegration });
    httpApi.addRoutes({ path: '/cart/remove', methods: [apigwv2.HttpMethod.POST], integration: proxyIntegration });
    httpApi.addRoutes({ path: '/cart/clear', methods: [apigwv2.HttpMethod.POST], integration: proxyIntegration });

    new cdk.CfnOutput(this, 'HttpApiId', {
      value: httpApi.httpApiId,
      description: 'Set as COMMERCE_AGENTCORE_API_ID in portfolio-stack.ts for /agentcore-lab proxy',
    });
    new cdk.CfnOutput(this, 'ApiUrl', {
      description: 'HTTP API base URL',
      value: httpApi.apiEndpoint,
    });
    new cdk.CfnOutput(this, 'RuntimeArn', { value: runtime.attrAgentRuntimeArn });
    new cdk.CfnOutput(this, 'GatewayId', { value: gateway.attrGatewayIdentifier });
    new cdk.CfnOutput(this, 'GatewayUrl', { value: gateway.attrGatewayUrl });
    new cdk.CfnOutput(this, 'MemoryId', { value: memory.attrMemoryId });
    new cdk.CfnOutput(this, 'KnowledgeBaseId', { value: knowledgeBase.attrKnowledgeBaseId });
    new cdk.CfnOutput(this, 'CatalogTableName', { value: catalogTable.tableName });
    new cdk.CfnOutput(this, 'ProxyFunctionName', { value: proxyFn.functionName });
  }
}
