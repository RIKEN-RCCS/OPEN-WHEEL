---
title: Graph View Screen
lang: en
permalink: /reference/3_workflow_screen/1_graphview.html
---
This chapter describes the functions of the graph view screen.

For specific examples of how to create and execute workflows, see [Tutorial]({{site.baseurl}}/tutorial/).

The graph view screen is organized as follows.

![img](./img/workflow_graphview.png "workflow_graghview")


|| Component | Description |
|----------|----------|---------------------------------|
| 1| Title (WHEEL) button | Go to the Home screen |
| 2| Project Name Area | Displays the name of the project being edited in the workflow. |
| 3| Status display area | Displays the STATUS (execution status) of the project. |
| 4| Edit date and time display area | Displays the date and time the project was created and updated. |
| 5| Workflow Screen Switching Button Area | Displays buttons for switching the workflow screen to Graph View, List View, or Text Editor |
| 6| Project Operation Buttons Area | Displays the Run, Stop, and Clean Project buttons. |
| 7| Save button area           | Validate project, Save Project, Discard Changes button appears. |
| 8| Hierarchy display/transition button | Displays the hierarchy of the currently displayed component |
| 9| Environment variable editor display button | Environment variable setting screen is displayed. |
|10| Component Library | Palette for adding components that are components of a workflow |
|11| Log display button | Displays logs about the creation and execution of the workflow. |

__About Connection Status Icon__
Next to the hamburger menu in the upper right corner of the screen, an icon indicates the connection status with the server.
- Green icon: Connected to server
- Red icon: Disconnected from server

When the connection status changes, a toast message is displayed.
{: .notice--info}

The following describes each area and button in detail.

### Status display area
The status display area shows the following statuses depending on the execution status of the entire project:

1. not-started: Before project execution
![img](./img/not-started.png "not_started")
2. preparing  : Preparing for Project Execution
![img](./img/preparing.png "preparing")
3. running    : Project running
![img](./img/running.png "running")
4. stopped    : Project execution stopped
![img](./img/stopped.png "stopped")
5. finished   : Project Finish (Normal Finish)
![img](./img/finished.png "finished")
6. failed     : End Project (Error occurs)
![img](./img/failed.png "failed")
7. holding     : Checking for jobs with unknown execution status
![img](./img/holding.png "holding")
8. unknown     : Job with unknown execution status
![img](./img/unknown.png "unknown")

__About holding__
The state after checking the execution status of submitted jobs was interrupted during project execution due to a restart of the WHEEL process. When WHEEL starts, a project which has such jobs goes into the holding state, and the execution status of the jobs is checked when the project is opened (the password or passphrase of the remote host is asked at this time if it is needed).
In this state, no project operations except cleanProject are accepted. cleanProject stops checking the jobs and cleans the project (the submitted jobs themselves are not deleted).
As soon as the job status check is completed, the project goes into another state by the same rule as the end of a usual run. The state of a workflow is decided from the components directly under it: unknown if any of them is unknown, failed if any of them is failed, still running if any of them is not finished (including one left in stage-out), and finished if all of them are finished. Disabled components and components which are decided not to be run (on the side an if did not choose, behind a disabled component, not run because of break / continue, and so on) are not counted. The state of the project is the state of the root workflow, and it is stopped if the root workflow is not finished. A job in for / while / foreach / PS leaves it still running even if all the components in it are finished, because its own end process is not done yet, so the project ends in stopped. When it is stopped, running the project continues from where it was.
{: .notice--info}

__About unknown__
The status changes to unknown when an error occurs more than the specified number of times when checking the execution status of a job submitted by WHEEL.
Move from the root workflow to the lower components to find the task components that are in the unknown state and check whether the execution status of the job has any effect on the success or failure of the entire workflow.
{: .notice--info}

### Project Operation Button Area
This area displays the buttons involved in running the project.

![img](./img/project_control_btn.png "control_button_area")

|| Component | Description |
|----------|----------|---------------------------------|
|1|run project button      | Start running the project |
|2|stop project button     | Stops project execution and returns to the state before execution |
|3|cleanup project button  | Deletes files generated during project execution and returns to the state before execution |

### Save button area
This area contains buttons for saving edited projects.

![img](./img/project_save.png "save_button_area")

|| Component | Description |
|----------|----------|---------------------------------|
|1|validate project button  | Validate project integrity |
|2|save project button  | Save project |
|3|revert project button | Revert project to previous save state |

__About save project button/revert project button behavior__
WHEEL uses git for file history management.
Your edits on the graph view screen are immediately reflected in the server-side file, but are not registered in the git repository until you click the save project button.
Click the revert project button to discard all changes made since the last commit and return the repository to the state it was in when it was last committed.<br/><br/>
For more information about git operations, see the developer documentation [detailed design document](https://github.com/{{site.repository}}/blob/main/documentMD/design/design.md).
{: .notice--info}

### Workflow screen changeover button area
This area displays buttons that switch the workflow screen between graph view, list view, and text editor.

![img](./img/change_view.png "change_view_area")

|| Component | Description |
|----------|----------|---------------------------------|
|1|graph view button   | Switches to the graph view screen. The graph view screen is the initial screen |
|2|list view button    | Switch to the list view screen |
|3|text editor button  | Switch to the text editor screen |

__About Transitions to Text Editor Screens__
Transitions to the text editor screen are limited by the selected state of the file or the selected state of the project.
If the transition cannot be made, the text editor button is displayed in a state that cannot be clicked.
{: .notice--info}


### Hierarchy display/transition buttons
A workflow has a hierarchical structure of components, but you can only view components in the same hierarchy at the same time on the graph view screen.

The hierarchy display area shows the position of the currently displayed component down the hierarchy from the root component of the project.

![img](./img/breadcrumbs.png "breadcrumbs")

In addition, click the tree view button at the left end of the hierarchy display area to display the hierarchy of the entire project.

![img](./img/component_tree.png "component_tree")

In both views, clicking a component switches the view to the displayed component.

### Environment Variable Editor Display Button
Click this button to display a screen for setting environment variables that can be used, for example, in shell scripts that run in the project.

![img](./img/environment_variables_editor.png "environment_variables_editor")

 - Create environment variables
You can add a new environment variable by entering the environment variable name in __name__ and the value in __value__ and clicking the __+__ button.
 - Edit environment variables
You can change it by clicking the __environment variable name__ or __value__ in the environment variable row you want to edit.
 - Delete environment variable
You can delete a previously set environment variable by clicking the trash can icon at the right end of the environment variable row that you want to delete.

After changing the settings, clicking the __save__ button will actually take effect.
Click the __cancel__ button to discard your changes and exit.

### Workflow Creation Area
Displays the child components of the currently displayed component.
Initially, the child components directly under the root component of the project are visible.

![img](./img/workflow_creation_area.png "workflow_creation_area")

In this area, drag and drop components from the component library to add them to your project.

Double-click a visible component to switch to display its subcomponents.

To switch to a higher component, use the hierarchical display or component tree described above.

#### Copy, Cut, and Paste Components
You can select a component and use the following keyboard shortcuts to copy, cut, and paste:

- __Ctrl+C (⌘+C on Mac)__: Copy the selected component
- __Ctrl+X (⌘+X on Mac)__: Cut the selected component
- __Ctrl+V (⌘+V on Mac)__: Paste the copied or cut component at the mouse cursor position
- __Esc__: Clear copy/cut status

Copied or cut components are displayed with a red border. Cut components are displayed with a dashed border.

You can also right-click a component to access copy and cut operations from the context menu.

Links of the pasted component are handled as follows (for both copy and cut).

- All links and file links that the pasted component has directly are removed
- File links that pass files between the pasted component and its lower components are also removed. If a lower component passes the files on to its own lower components, they are followed and removed down to the lowest component. However, if an input file (output file) of a component on the way also passes files with another component inside the pasted component, the file links beyond that input file (output file) are kept
- Links and file links closed inside the pasted component are kept

#### Zoom Feature
You can adjust the.
- __ペースト__: 事前にコピーまたはカットしたコンポーネントをカーソル位置にペーストします（コンポーネントがコピー/カットされている場合のみ表示）
- __インポート__: コンポーネントアーカイブファイル（.tgz）を現在のワークフローにインポートします


### ログ表示ボタン
ワークフローの作成時や実行時等に出力されるログを表示します。

![img](./img/log_button.png "log_button")

ボタンをクリックすると、次のようなログ表示エリアが表れます。

![img](./img/log_screen.png "log_screen")

ログ表示エリアには以下の機能があります。

||構成要素|説明|
|----------|----------|---------------------------------|
|1|clear all log ボタン|それまでに表示された全てのログが消去されます|
|2|category ボタン|表示するログのカテゴリをフィルタリングできます|
|3|download debug ボタン|デバッグ用のログファイルをダウンロードします|

#### カテゴリフィルタ
__category__ ボタンをクリックすると、表示するログのカテゴリを選択できます。
カテゴリは以下のように分類されています。

- __system__: info, warn, error - システムメッセージやプロジェクトの実行状況に関する情報
- __script__: stdout, stderr, sshout - スクリプトの実行結果
  - stdout: ローカルホストで実行されたタスクの標準出力
  - stderr: ローカルホストで実行されたタスクの標準エラー出力
  - sshout: リモートホストで実行されたタスクの標準出力および標準エラー出力

各カテゴリのチェックボックスをオン/オフすることで、表示するログをフィルタリングできます。

最上部の△ボタンをクリックすると、ログ表示エリアが下部に折り畳まれます。


--------
[リファレンスマニュアルのトップページに戻る]({{ site.baseurl }}/reference/)
