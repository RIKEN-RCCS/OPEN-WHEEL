---
title: Foreach
lang: en
permalink: /reference/4_component/05_Foreach.html
---

![img](./img/foreach.png "foreach")

A Foreach component iterates through its subcomponents based on a list of configured indexes, like a for loop in a shell script.

You can set the following properties for Foreach components:

### indexList
![img](./img/loop_setting.png "loop setting")

Sets the list of index values.  
Enter the desired index value in the input field and click the + button to add it. 

__About Referencing Index Values__  
To use the current index value from a subcomponent during a loop, it can be referenced in the __$WHEEL_CURRENT_INDEX__ environment variable.  
{: .notice--info}

### number of instances to keep
Specifies the maximum number of directories to keep for each index.
If unspecified, all directories are saved.

For details, see [Foreach Component Run-time Behavior](#foreach-component-run-time-behavior) below.


### skip copy

Sets the list of files, directories, or glob patterns to exclude from the copy operation between loop iterations.

Files and directories matching the specified patterns are not copied when WHEEL creates a new iteration directory from the previous one.
A pattern without "/" (e.g. `output.dat`, `*.log`) matches a file or directory of that name at any level under the loop component, including files in its lower components. A pattern with "/" (e.g. `task0/output.dat`) is a path relative to the directory of the loop component.
This is useful for excluding large output files or temporary files generated during previous iterations.

Enter the desired pattern in the input field and click the + button to add it.
Glob patterns (e.g., `*.log`, `output_*`, `results/`) are supported.

### Foreach Component Run-time Behavior
The Foreach component behaves the same way as the For component, but the index value is not calculated; instead, the values set in indexList are used starting from the beginning of the list.
Terminates execution of the entire component when it reaches the end of the list.

The separator escalation (`_` -> `__` -> `___`) that happens when an instance directory name collides with an existing component, file, or directory works the same way as for the For component. See [For Component Run-time Behavior]({{site.baseurl}}/reference/4_component/03_For.html#for-component-run-time-behavior) for details.

--------
[Return to Component Details]({{site.baseurl}}/reference/4_component/)

