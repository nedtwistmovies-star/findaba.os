
import fs from 'fs/promises';
import path from 'path';
import axios from 'axios';

const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const GITHUB_REPO = process.env.GITHUB_REPO;

async function getAllFiles(dir: string, baseDir: string = dir): Promise<{ path: string; content: string }[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files: { path: string; content: string }[] = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relativePath = path.relative(baseDir, fullPath);

    if (entry.isDirectory()) {
      if (['node_modules', '.git', 'dist', '.next', '.cortex', '.gemini'].includes(entry.name)) continue;
      files.push(...(await getAllFiles(fullPath, baseDir)));
    } else {
      // Skip large binary files or specific extensions if needed
      if (entry.name.endsWith('.png') || entry.name.endsWith('.jpg') || entry.name.endsWith('.jpeg') || entry.name.endsWith('.ico')) {
          // For images, we might want to skip or handle differently, but for now let's try to include them as base64 if they are small
          const stats = await fs.stat(fullPath);
          if (stats.size > 100000) continue; // Skip files > 100KB for this script
      }
      
      try {
        const content = await fs.readFile(fullPath, 'utf-8');
        files.push({ path: relativePath, content });
      } catch (e) {
        console.warn(`Skipping binary or unreadable file: ${relativePath}`);
      }
    }
  }
  return files;
}

async function sync() {
  if (!GITHUB_TOKEN || !GITHUB_REPO) {
    console.error("Missing GITHUB_TOKEN or GITHUB_REPO environment variables.");
    process.exit(1);
  }

  let repoPath = GITHUB_REPO;
  if (repoPath.startsWith('http')) {
    const url = new URL(repoPath);
    repoPath = url.pathname.slice(1);
    if (repoPath.endsWith('.git')) {
      repoPath = repoPath.slice(0, -4);
    }
  }

  const [owner, repo] = repoPath.split('/');
  const headers = {
    Authorization: `token ${GITHUB_TOKEN}`,
    Accept: 'application/vnd.github.v3+json',
  };

  try {
    console.log(`Initiating full sync to ${owner}/${repo}...`);
    const files = await getAllFiles(process.cwd());
    console.log(`Found ${files.length} files to sync.`);
    
    // 1. Get default branch
    const repoInfo = await axios.get(`https://api.github.com/repos/${owner}/${repo}`, { headers });
    const branch = repoInfo.data.default_branch;
    console.log(`Target branch: ${branch}`);

    // 2. Get latest commit
    const ref = await axios.get(`https://api.github.com/repos/${owner}/${repo}/git/refs/heads/${branch}`, { headers });
    const latestCommitSha = ref.data.object.sha;

    // 3. Create tree
    // We'll send files in chunks if needed, but for now let's try all at once
    const treeData = files.map(f => ({
      path: f.path,
      mode: '100644',
      type: 'blob',
      content: f.content
    }));

    console.log("Creating tree...");
    const tree = await axios.post(`https://api.github.com/repos/${owner}/${repo}/git/trees`, {
      base_tree: latestCommitSha,
      tree: treeData
    }, { headers });

    // 4. Create commit
    console.log("Creating commit...");
    const commit = await axios.post(`https://api.github.com/repos/${owner}/${repo}/git/commits`, {
      message: 'chore: Update project files',
      tree: tree.data.sha,
      parents: [latestCommitSha]
    }, { headers });

    // 5. Update ref
    console.log("Updating branch reference...");
    await axios.patch(`https://api.github.com/repos/${owner}/${repo}/git/refs/heads/${branch}`, {
      sha: commit.data.sha
    }, { headers });

    console.log("Sync successful!");
    console.log("Commit URL:", `https://github.com/${owner}/${repo}/commit/${commit.data.sha}`);
  } catch (error: any) {
    console.error("Sync failed!");
    if (error.response) {
      console.error("Status:", error.response.status);
      console.error("Data:", JSON.stringify(error.response.data, null, 2));
    } else {
      console.error("Error:", error.message);
    }
    process.exit(1);
  }
}

sync();
